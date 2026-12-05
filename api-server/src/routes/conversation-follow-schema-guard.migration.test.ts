import { afterAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

describe("conversation migration refuses legacy text-keyed follow schema", () => {
  it("fails before creating RPCs when user_follows endpoints are TEXT", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE public.user_follows (
          follower_id text NOT NULL,
          following_id text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (follower_id, following_id)
        );
      `);
      const sql = await readFile(
        "supabase/migrations/0062_atomic_conversation_list_and_dm_creation.sql",
        "utf8",
      );
      await expect(db.exec(sql)).rejects.toThrow(/0062 stopped: public\.user_follows must have UUID/i);
      const functions = await db.query<{ count: number }>(`
        SELECT count(*)::int AS count
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('list_conversations_for_member_v1','create_direct_conversation_v1')
      `);
      expect(functions.rows[0].count).toBe(0);
      const columns = await db.query<{ follower_type: string; following_type: string }>(`
        SELECT
          (SELECT data_type FROM information_schema.columns
            WHERE table_schema='public' AND table_name='user_follows' AND column_name='follower_id') AS follower_type,
          (SELECT data_type FROM information_schema.columns
            WHERE table_schema='public' AND table_name='user_follows' AND column_name='following_id') AS following_type
      `);
      expect(columns.rows[0]).toEqual({ follower_type: "text", following_type: "text" });
    } finally {
      await db.close();
    }
  });
});
