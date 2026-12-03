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
    CREATE TABLE public.conversation_participants (
      conversation_id text NOT NULL,
      user_id uuid NOT NULL,
      PRIMARY KEY (conversation_id, user_id)
    );
    ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT ON public.conversation_participants TO anon, authenticated, service_role;
    CREATE POLICY "users can insert themselves into a conversation"
      ON public.conversation_participants FOR INSERT
      WITH CHECK (auth.uid() = user_id);
    CREATE POLICY "participants can read membership"
      ON public.conversation_participants FOR SELECT
      USING (auth.uid() = user_id OR EXISTS (
        SELECT 1 FROM public.conversation_participants p
        WHERE p.conversation_id = conversation_participants.conversation_id
          AND p.user_id = auth.uid()
      ));
  `);
}, 30000);

afterAll(async () => { await db?.close(); });

describe("conversation membership write boundary proposal", () => {
  it("demonstrates why the old self-insert policy is unsafe", async () => {
    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [alice]);
      await db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
        ["private-conversation-owned-by-bob", alice],
      );
      const rows = await db.query("SELECT conversation_id,user_id FROM public.conversation_participants");
      expect(rows.rows).toEqual([{ conversation_id: "private-conversation-owned-by-bob", user_id: alice }]);
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("removes browser self-join writes while retaining server-only insert capability", async () => {
    const sql = await proposal();
    await db.exec(sql);
    await db.exec(sql); // Forward proposal is idempotent.

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        if (role === "authenticated") {
          await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [alice]);
        }
        await expect(db.query(
          "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
          ["private-conversation", role === "authenticated" ? alice : bob],
        )).rejects.toMatchObject({ code: "42501" });
      } finally {
        await db.exec("RESET ROLE");
      }
    }

    await db.exec("SET ROLE service_role");
    try {
      await db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ($1,$2)",
        ["private-conversation", alice],
      );
      const rows = await db.query("SELECT count(*)::int AS count FROM public.conversation_participants");
      expect(rows.rows).toEqual([{ count: 1 }]);
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
