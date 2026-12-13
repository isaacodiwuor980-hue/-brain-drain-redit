import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const proposal = () => readFile("supabase/proposals/0018_conversation_membership_server_only.sql", "utf8");
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

    CREATE TABLE public.conversations (id text PRIMARY KEY);
    CREATE TABLE public.conversation_participants (
      conversation_id text NOT NULL REFERENCES public.conversations(id),
      user_id uuid NOT NULL,
      role text NOT NULL DEFAULT 'member',
      PRIMARY KEY (conversation_id, user_id)
    );
    CREATE TABLE public.messages (
      id text PRIMARY KEY,
      conversation_id text NOT NULL REFERENCES public.conversations(id),
      sender_id uuid NOT NULL,
      content text NOT NULL
    );

    ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT ON public.conversations TO anon, authenticated, service_role;
    GRANT SELECT, INSERT ON public.conversation_participants TO anon, authenticated, service_role;
    GRANT SELECT, INSERT ON public.messages TO anon, authenticated, service_role;

    CREATE POLICY "participants can read conversations"
      ON public.conversations FOR SELECT
      USING (EXISTS (
        SELECT 1 FROM public.conversation_participants p
        WHERE p.conversation_id = conversations.id AND p.user_id = auth.uid()
      ));
    CREATE POLICY "participants can read membership"
      ON public.conversation_participants FOR SELECT
      USING (auth.uid() = user_id OR EXISTS (
        SELECT 1 FROM public.conversation_participants p2
        WHERE p2.conversation_id = conversation_participants.conversation_id
          AND p2.user_id = auth.uid()
      ));
    CREATE POLICY "users can insert themselves into a conversation"
      ON public.conversation_participants FOR INSERT
      WITH CHECK (auth.uid() = user_id);
    CREATE POLICY "participants can read messages"
      ON public.messages FOR SELECT
      USING (EXISTS (
        SELECT 1 FROM public.conversation_participants p
        WHERE p.conversation_id = messages.conversation_id AND p.user_id = auth.uid()
      ));
    CREATE POLICY "users can send messages as themselves"
      ON public.messages FOR INSERT
      WITH CHECK (auth.uid() = sender_id);

    INSERT INTO public.conversations(id) VALUES ('private-conversation');
    INSERT INTO public.conversation_participants(conversation_id,user_id)
      VALUES ('private-conversation','00000000-0000-4000-8000-000000000002');
    INSERT INTO public.messages(id,conversation_id,sender_id,content)
      VALUES ('existing-message','private-conversation','00000000-0000-4000-8000-000000000002','hello');
  `);
}, 30000);

afterAll(async () => { await db?.close(); });

describe("conversation membership and messaging authorization proposal", () => {
  it("demonstrates that the old policy lets a non-member self-join by ID", async () => {
    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [alice]);
      await db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
        ["private-conversation", alice],
      );
    } finally {
      await db.exec("RESET ROLE");
    }
    const rows = await db.query(
      "SELECT user_id FROM public.conversation_participants WHERE conversation_id='private-conversation' ORDER BY user_id"
    );
    expect(rows.rows).toEqual([{user_id:alice},{user_id:bob}]);
  });

  it("shows the baseline membership read policy recursively queries itself", async () => {
    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [bob]);
      await expect(db.query("SELECT user_id FROM public.conversation_participants"))
        .rejects.toThrow(/infinite recursion detected in policy/);
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("blocks browser self-joins and non-member message sends, while members retain access", async () => {
    await db.query("DELETE FROM public.conversation_participants WHERE user_id=$1", [alice]);
    const sql = await proposal();
    await db.exec(sql);
    await db.exec(sql); // Forward migration is idempotent.

    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [alice]);
      await expect(db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
        ["private-conversation", alice],
      )).rejects.toMatchObject({code:"42501"});
      await expect(db.query(
        "INSERT INTO public.messages(id,conversation_id,sender_id,content) VALUES ($1,$2,$3,$4)",
        ["forbidden-message","private-conversation",alice,"unauthorized"],
      )).rejects.toMatchObject({code:"42501"});
      expect((await db.query("SELECT id FROM public.messages")).rows).toEqual([]);
      expect((await db.query("SELECT user_id FROM public.conversation_participants")).rows).toEqual([]);
    } finally {
      await db.exec("RESET ROLE");
    }

    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [bob]);
      expect((await db.query("SELECT id FROM public.conversations")).rows).toEqual([{id:"private-conversation"}]);
      expect((await db.query("SELECT user_id FROM public.conversation_participants ORDER BY user_id")).rows).toEqual([{user_id:bob}]);
      expect((await db.query("SELECT id FROM public.messages")).rows).toEqual([{id:"existing-message"}]);
      await db.query(
        "INSERT INTO public.messages(id,conversation_id,sender_id,content) VALUES ($1,$2,$3,$4)",
        ["member-message","private-conversation",bob,"authorized"],
      );
      await expect(db.query(
        "INSERT INTO public.messages(id,conversation_id,sender_id,content) VALUES ($1,$2,$3,$4)",
        ["spoofed-message","private-conversation",alice,"spoofed"],
      )).rejects.toMatchObject({code:"42501"});
    } finally {
      await db.exec("RESET ROLE");
    }

    // An anonymous browser has no private-schema usage or helper EXECUTE.
    await db.exec("SET ROLE anon");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
      await expect(db.query("SELECT private.is_current_user_conversation_participant('private-conversation')"))
        .rejects.toMatchObject({code:"42501"});
      expect((await db.query("SELECT id FROM public.conversations")).rows).toEqual([]);
      expect((await db.query("SELECT user_id FROM public.conversation_participants")).rows).toEqual([]);
      expect((await db.query("SELECT id FROM public.messages")).rows).toEqual([]);
      await expect(db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
        ["private-conversation", alice],
      )).rejects.toMatchObject({code:"42501"});
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("keeps participant creation available to the trusted service role", async () => {
    await db.exec("SET ROLE service_role");
    try {
      await db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
        ["private-conversation",alice],
      );
      const rows = await db.query("SELECT count(*)::int AS count FROM public.conversation_participants");
      expect(rows.rows).toEqual([{count:2}]);
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
