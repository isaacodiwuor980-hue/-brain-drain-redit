import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";

let db: PGlite;

function directConversationId(first: string, second: string) {
  const [a,b] = [first,second].sort();
  const digest = createHash("sha256").update(`${a}:${b}`).digest("hex").slice(0,40);
  return `dm-${digest}`;
}

async function list(viewerId: string, limit = 200) {
  return db.query<{ id: string; last_message: string; is_brain: boolean; participant_ids: string[] }>(
    "SELECT * FROM public.list_conversations_for_member_v1($1::uuid,$2::integer)",
    [viewerId, limit],
  );
}

async function create(creator: string, recipient: string) {
  return db.query<{ result: Record<string, unknown> }>(
    "SELECT public.create_direct_conversation_v1($1::uuid,$2::uuid,$3::text) AS result",
    [creator, recipient, directConversationId(creator,recipient)],
  );
}

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.user_follows (
      follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      following_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(follower_id,following_id),
      CHECK (follower_id <> following_id)
    );
    CREATE TABLE public.conversations (
      id text PRIMARY KEY,
      last_message text,
      last_message_at timestamptz,
      unread_count integer NOT NULL DEFAULT 0,
      is_brain boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.conversation_participants (
      conversation_id text NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'member',
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(conversation_id,user_id)
    );
    CREATE TABLE public.messages (
      id text PRIMARY KEY,
      conversation_id text NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      sender_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'),('${bob}'),('${outsider}');
    INSERT INTO public.user_follows(follower_id,following_id) VALUES ('${alice}','${bob}');
    INSERT INTO public.conversations(id,last_message,last_message_at,is_brain,created_at)
      VALUES ('existing-dm','old message','2026-12-04T00:00:00Z',false,'2026-12-01T00:00:00Z');
    INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES
      ('existing-dm','${alice}'),('existing-dm','${bob}');
  `);
  await db.exec(await readFile("supabase/migrations/0062_atomic_conversation_list_and_dm_creation.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("atomic conversation list and DM creation (disposable PGlite)", () => {
  it("lists only conversations where the mapped viewer is a current participant", async () => {
    const first = await list(alice);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({
      id: "existing-dm",
      last_message: "old message",
      is_brain: false,
    });
    expect(first.rows[0].participant_ids).toEqual([alice,bob]);

    const bobRows = await list(bob);
    expect(bobRows.rows).toHaveLength(1);
    expect(bobRows.rows[0].id).toBe("existing-dm");

    await db.query("DELETE FROM public.conversation_participants WHERE conversation_id='existing-dm' AND user_id=$1",[alice]);
    expect((await list(alice)).rows).toHaveLength(0);
  });

  it("rejects direct-message creation when no current follow edge exists", async () => {
    await expect(create(alice,outsider)).rejects.toMatchObject({ code: "42501" });
    expect((await db.query("SELECT id FROM public.conversations ORDER BY id")).rows)
      .toEqual([{ id: "existing-dm" }]);
  });

  it("creates a deterministic pair once and replays without inserting extra participants", async () => {
    const first = await create(alice,bob);
    expect(first.rows[0].result).toMatchObject({
      id: directConversationId(alice,bob),
      participant_ids: [alice,bob],
      created: true,
      last_message: null,
      is_brain: false,
    });
    const replay = await create(bob,alice);
    expect(replay.rows[0].result).toMatchObject({
      id: directConversationId(alice,bob),
      participant_ids: [alice,bob],
      created: false,
    });
    const membership = await db.query(
      "SELECT user_id FROM public.conversation_participants WHERE conversation_id=$1 ORDER BY user_id",
      [directConversationId(alice,bob)],
    );
    expect(membership.rows).toEqual([{user_id:alice},{user_id:bob}]);
  });

  it("refuses to repair an inconsistent existing deterministic conversation", async () => {
    const id = directConversationId(alice,outsider);
    await db.query("INSERT INTO public.user_follows(follower_id,following_id) VALUES ($1,$2)",[alice,outsider]);
    await db.query("INSERT INTO public.conversations(id) VALUES ($1)",[id]);
    await db.query("INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",[id,outsider]);
    await expect(create(alice,outsider)).rejects.toMatchObject({ code: "23505" });
    const members = await db.query("SELECT user_id FROM public.conversation_participants WHERE conversation_id=$1",[id]);
    expect(members.rows).toEqual([{user_id:outsider}]);
  });

  it("validates pair identity and authorizes functions without direct service-role writes", async () => {
    await expect(db.query(
      "SELECT public.create_direct_conversation_v1($1::uuid,$2::uuid,'dm-wrong')",
      [alice,bob],
    )).rejects.toMatchObject({ code: "22023" });
    const grants = await db.query<{
      anonList:boolean; authList:boolean; serviceList:boolean;
      anonCreate:boolean; authCreate:boolean; serviceCreate:boolean;
      serviceConversationInsert:boolean; serviceParticipantInsert:boolean; serviceMessageInsert:boolean;
    }>(`
      SELECT
        has_function_privilege('anon','public.list_conversations_for_member_v1(uuid,integer)','EXECUTE') AS "anonList",
        has_function_privilege('authenticated','public.list_conversations_for_member_v1(uuid,integer)','EXECUTE') AS "authList",
        has_function_privilege('service_role','public.list_conversations_for_member_v1(uuid,integer)','EXECUTE') AS "serviceList",
        has_function_privilege('anon','public.create_direct_conversation_v1(uuid,uuid,text)','EXECUTE') AS "anonCreate",
        has_function_privilege('authenticated','public.create_direct_conversation_v1(uuid,uuid,text)','EXECUTE') AS "authCreate",
        has_function_privilege('service_role','public.create_direct_conversation_v1(uuid,uuid,text)','EXECUTE') AS "serviceCreate",
        has_table_privilege('service_role','public.conversations','INSERT') AS "serviceConversationInsert",
        has_table_privilege('service_role','public.conversation_participants','INSERT') AS "serviceParticipantInsert",
        has_table_privilege('service_role','public.messages','INSERT') AS "serviceMessageInsert"
    `);
    expect(grants.rows[0]).toEqual({
      anonList:false, authList:false, serviceList:true,
      anonCreate:false, authCreate:false, serviceCreate:true,
      serviceConversationInsert:false, serviceParticipantInsert:false, serviceMessageInsert:false,
    });
  });
});
