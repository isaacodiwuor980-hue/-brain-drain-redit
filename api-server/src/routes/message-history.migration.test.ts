import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const messageId = (index: number) => "10000000-0000-4000-8000-" + String(index).padStart(12, "0");

let db: PGlite;

async function page(
  conversationId: string,
  viewerId: string,
  beforeAt: string | null = null,
  beforeId: string | null = null,
  limit = 50,
) {
  return db.query<{
    id: string;
    conversation_id: string;
    sender_id: string;
    content: string;
    created_at: string;
  }>(
    "SELECT * FROM public.read_conversation_messages_v1($1::text,$2::uuid,$3::timestamptz,$4::text,$5::integer)",
    [conversationId, viewerId, beforeAt, beforeId, limit],
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.conversations (
      id text PRIMARY KEY,
      last_message text,
      last_message_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.conversation_participants (
      conversation_id text NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'member',
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (conversation_id,user_id)
    );
    CREATE TABLE public.messages (
      id text PRIMARY KEY,
      conversation_id text NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      sender_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
    INSERT INTO public.conversations(id) VALUES ('dm-a'),('dm-b');
    INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES
      ('dm-a','00000000-0000-4000-8000-000000000001'),('dm-a','00000000-0000-4000-8000-000000000002'),('dm-b','00000000-0000-4000-8000-000000000002');
    INSERT INTO public.messages(id,conversation_id,sender_id,content,created_at)
    SELECT
      '10000000-0000-4000-8000-' || lpad(i::text,12,'0'),
      'dm-a',
      CASE WHEN i % 2 = 0 THEN '00000000-0000-4000-8000-000000000001'::uuid ELSE '00000000-0000-4000-8000-000000000002'::uuid END,
      'message ' || i::text,
      '2026-12-05T00:00:00Z'::timestamptz + (i / 2) * interval '1 second'
    FROM generate_series(1,55) AS i;
    INSERT INTO public.messages(id,conversation_id,sender_id,content)
      VALUES ('20000000-0000-4000-8000-000000000001','dm-b','00000000-0000-4000-8000-000000000002','other conversation');
    CREATE FUNCTION public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)
      RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
  `);
  await db.exec(await readFile("supabase/migrations/0060_atomic_conversation_history_authorization.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("atomic conversation history authorization migration (disposable PGlite)", () => {
  it("returns only the mapped viewer's conversation page in stable keyset order", async () => {
    const first = await page("dm-a", alice);
    expect(first.rows).toHaveLength(51);
    expect(first.rows.every(row => row.conversation_id === "dm-a")).toBe(true);
    expect(first.rows.every(row => [alice,bob].includes(row.sender_id))).toBe(true);
    expect(first.rows[0].id).toBe(messageId(55));
    expect(first.rows[49].id).toBe(messageId(6));

    const second = await page("dm-a", alice, first.rows[49].created_at, first.rows[49].id);
    expect(second.rows).toHaveLength(5);
    expect(second.rows[0].id).toBe(messageId(5));
    expect(second.rows[4].id).toBe(messageId(1));
    expect(second.rows.every(row => row.conversation_id === "dm-a")).toBe(true);
  });

  it("denies an authenticated caller who is not a current participant", async () => {
    await expect(page("dm-a", outsider)).rejects.toMatchObject({ code: "42501" });
    await expect(page("dm-b", alice)).rejects.toMatchObject({ code: "42501" });
  });

  it("rechecks live membership after revocation rather than trusting prior access", async () => {
    await expect(page("dm-a", alice)).resolves.toMatchObject({ rows: expect.any(Array) });
    await db.query("DELETE FROM public.conversation_participants WHERE conversation_id='dm-a' AND user_id=$1",[alice]);
    await expect(page("dm-a", alice)).rejects.toMatchObject({ code: "42501" });
  });

  it("validates target, cursor tuple and page size before returning rows", async () => {
    await expect(page("dm-a", alice, null, messageId(1))).rejects.toMatchObject({ code: "22023" });
    await expect(page("dm-a", alice, "2026-12-05T00:00:00Z", null)).rejects.toMatchObject({ code: "22023" });
    await expect(page("dm-a", alice, null, null, 0)).rejects.toMatchObject({ code: "22023" });
    await expect(page("dm-a", alice, null, null, 51)).rejects.toMatchObject({ code: "22023" });
    await expect(page("missing", alice)).rejects.toMatchObject({ code: "42501" });
  });

  it("allows only the server role to execute both history and idempotent send RPCs", async () => {
    const grants = await db.query<{
      anonHistory: boolean;
      authHistory: boolean;
      serviceHistory: boolean;
      anonSend: boolean;
      authSend: boolean;
      serviceSend: boolean;
    }>(`
      SELECT
        has_function_privilege('anon','public.read_conversation_messages_v1(text,uuid,timestamptz,text,integer)','EXECUTE') AS "anonHistory",
        has_function_privilege('authenticated','public.read_conversation_messages_v1(text,uuid,timestamptz,text,integer)','EXECUTE') AS "authHistory",
        has_function_privilege('service_role','public.read_conversation_messages_v1(text,uuid,timestamptz,text,integer)','EXECUTE') AS "serviceHistory",
        has_function_privilege('anon','public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)','EXECUTE') AS "anonSend",
        has_function_privilege('authenticated','public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)','EXECUTE') AS "authSend",
        has_function_privilege('service_role','public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)','EXECUTE') AS "serviceSend"
    `);
    expect(grants.rows[0]).toEqual({
      anonHistory: false,
      authHistory: false,
      serviceHistory: true,
      anonSend: false,
      authSend: false,
      serviceSend: true,
    });
  });
});
