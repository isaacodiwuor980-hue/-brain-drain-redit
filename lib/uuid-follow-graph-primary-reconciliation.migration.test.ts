import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";

const proposalPath = "supabase/proposals/0034_uuid_native_follow_graph_primary_reconciliation.sql";
const userA = "10000000-0000-4000-8000-000000000001";
const userB = "10000000-0000-4000-8000-000000000002";

async function createDatabase(schema: "legacy-empty" | "legacy-populated" | "uuid") {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE SCHEMA private;
    CREATE TABLE public.server_feature_flags (name text PRIMARY KEY, enabled boolean NOT NULL);
  `);
  if (schema === "uuid") {
    await db.exec(`
      CREATE TABLE public.user_follows (
        follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        following_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (follower_id, following_id)
      );
      ALTER TABLE public.user_follows ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.user_follows TO service_role;
    `);
  } else {
    await db.exec(`
      CREATE TABLE public.user_follows (
        follower_id text NOT NULL,
        followee_id text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (follower_id, followee_id)
      );
      ALTER TABLE public.user_follows ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.user_follows TO service_role;
    `);
    if (schema === "legacy-populated") {
      await db.exec("INSERT INTO public.user_follows(follower_id, followee_id) VALUES ('legacy-a', 'legacy-b')");
    }
  }
  return db;
}

describe("primary UUID follow-graph reconciliation proposal (PGlite only)", () => {
  let db: PGlite | undefined;
  afterAll(async () => {
    await db?.close();
  });

  it("archives only the empty text table and creates the UUID-only service RPC", async () => {
    db = await createDatabase("legacy-empty");
    const sql = await readFile(proposalPath, "utf8");
    await db.exec(sql);
    await db.exec(sql);

    const result = await db.query(`
      SELECT
        (SELECT count(*) FROM private.user_follows_text_archive_20261222) AS archived_rows,
        (SELECT data_type FROM information_schema.columns
          WHERE table_schema='public' AND table_name='user_follows' AND column_name='follower_id') AS follower_type,
        (SELECT data_type FROM information_schema.columns
          WHERE table_schema='public' AND table_name='user_follows' AND column_name='following_id') AS following_type,
        (SELECT relrowsecurity FROM pg_class WHERE oid='public.user_follows'::regclass) AS rls,
        has_table_privilege('anon','public.user_follows','SELECT') AS anon_read,
        has_table_privilege('authenticated','public.user_follows','SELECT') AS authenticated_read,
        has_table_privilege('service_role','public.user_follows','SELECT') AS service_read,
        has_function_privilege('anon','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS anon_execute,
        has_function_privilege('authenticated','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS authenticated_execute,
        has_function_privilege('service_role','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS service_execute,
        (SELECT enabled FROM public.server_feature_flags WHERE name='following_feed_v1') AS flag_enabled
    `);
    expect(result.rows).toEqual([{
      archived_rows: 0,
      follower_type: "uuid",
      following_type: "uuid",
      rls: true,
      anon_read: false,
      authenticated_read: false,
      service_read: true,
      anon_execute: false,
      authenticated_execute: false,
      service_execute: true,
      flag_enabled: false,
    }]);

    await db.exec(`INSERT INTO auth.users(id) VALUES ('${userA}'), ('${userB}');`);
    const followed = await db.query<{ following: string }>(
      "SELECT public.set_user_follow_v1($1::uuid,$2::uuid,true)->>'isFollowing' AS following",
      [userA,userB],
    );
    expect(followed.rows[0].following).toBe("true");
    const unfollowed = await db.query<{ following: string }>(
      "SELECT public.set_user_follow_v1($1::uuid,$2::uuid,false)->>'isFollowing' AS following",
      [userA,userB],
    );
    expect(unfollowed.rows[0].following).toBe("false");
  });

  it("fails closed and preserves non-empty legacy relationships", async () => {
    const isolated = await createDatabase("legacy-populated");
    try {
      const sql = await readFile(proposalPath, "utf8");
      const failure = await isolated.exec(sql).then(() => null, (error) => error);
      expect(failure).not.toBeNull();
      expect(String(failure)).toContain("legacy user_follows contains 1 rows");
      await isolated.exec("ROLLBACK").catch(() => undefined);
      const result = await isolated.query("SELECT follower_id, followee_id FROM public.user_follows");
      expect(result.rows).toEqual([{ follower_id: "legacy-a", followee_id: "legacy-b" }]);
      const archived = await isolated.query<{ archived: string | null }>("SELECT to_regclass('private.user_follows_text_archive_20261222') AS archived");
      expect(archived.rows[0].archived).toBeNull();
    } finally {
      await isolated.close();
    }
  });

  it("accepts the already UUID-native staging schema without archiving it", async () => {
    const isolated = await createDatabase("uuid");
    try {
      const sql = await readFile(proposalPath, "utf8");
      await isolated.exec(sql);
      const result = await isolated.query(`
        SELECT
          to_regclass('private.user_follows_text_archive_20261222') AS archived,
          has_function_privilege('service_role','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS service_execute
      `);
      expect(result.rows).toEqual([{ archived: null, service_execute: true }]);
    } finally {
      await isolated.close();
    }
  });
});
