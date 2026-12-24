import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const carol = "00000000-0000-4000-8000-000000000003";
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.server_feature_flags(
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text NOT NULL UNIQUE,
      follower_count integer NOT NULL DEFAULT 0,
      following_count integer NOT NULL DEFAULT 0
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}'), ('${carol}');
    INSERT INTO public.profiles(id, username) VALUES
      ('${alice}', 'alice'), ('${bob}', 'bob');
  `);
  await db.exec(await readFile("supabase/migrations/0028_uuid_native_follow_graph.sql", "utf8"));
  // Pre-existing drift: alice already follows bob in the graph, but the
  // counters were never updated because 0028 installed no trigger.
  await db.query(
    "INSERT INTO public.user_follows(follower_id, following_id) VALUES ($1::uuid, $2::uuid)",
    [alice, bob],
  );
  await db.exec(await readFile("supabase/migrations/20261217090000_user_follows_count_sync_v1.sql", "utf8"));
}, 30000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.query("DELETE FROM public.user_follows");
  await db.query("UPDATE public.profiles SET follower_count = 0, following_count = 0");
});

async function counts(id: string) {
  const result = await db.query<{ follower_count: number; following_count: number }>(
    "SELECT follower_count, following_count FROM public.profiles WHERE id = $1",
    [id],
  );
  return result.rows[0];
}

describe("user_follows count sync migration (synthetic PGlite only)", () => {
  it("refuses a legacy text/followee_id graph instead of guessing a conversion", async () => {
    const incompatible = new PGlite();
    try {
      await incompatible.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role BYPASSRLS;
        CREATE TABLE public.profiles (
          id uuid PRIMARY KEY,
          follower_count integer NOT NULL DEFAULT 0,
          following_count integer NOT NULL DEFAULT 0
        );
        CREATE TABLE public.user_follows (
          follower_id text NOT NULL,
          followee_id text NOT NULL
        );
        ALTER TABLE public.user_follows ENABLE ROW LEVEL SECURITY;
      `);
      const migrationSql = await readFile(
        "supabase/migrations/20261217090000_user_follows_count_sync_v1.sql",
        "utf8",
      );
      await expect(incompatible.exec(migrationSql)).rejects.toThrow(/requires UUID follower_id\/following_id/);
    } finally {
      await incompatible.close();
    }
  });

  it("backfills counts that drifted before the trigger existed", async () => {
    // beforeEach cleared the table, so re-assert the backfill contract directly
    // by inserting through the trigger and then re-running the recompute step.
    expect(await counts(bob)).toEqual({ follower_count: 0, following_count: 0 });
    const migrationSql = await readFile(
      "supabase/migrations/20261217090000_user_follows_count_sync_v1.sql",
      "utf8",
    );
    // Simulate a drifted row, then prove the migration's recompute repairs it.
    await db.query("UPDATE public.profiles SET follower_count = 99, following_count = 42 WHERE id = $1", [alice]);
    await db.exec(migrationSql);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 0 });
  });

  it("keeps both endpoints' counters in sync on follow and unfollow", async () => {
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 1 });
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });

    // Idempotent re-follow must not double-count.
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });

    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, false)", [alice, bob]);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 0 });
    expect(await counts(bob)).toEqual({ follower_count: 0, following_count: 0 });
  });

  it("counts edges from several followers independently", async () => {
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, carol]);
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [carol, bob]);

    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 2 });
    expect(await counts(bob)).toEqual({ follower_count: 2, following_count: 0 });
    // carol has no profiles row, so no counter can be derived for her; the
    // trigger must simply skip the missing row rather than fail the follow.
    expect((await db.query("SELECT 1 FROM public.profiles WHERE id = $1", [carol])).rows).toEqual([]);
  });

  it("only service_role can execute the trigger function directly", async () => {
    const privileges = await db.query(`
      SELECT
        has_function_privilege('anon', 'public.sync_user_follow_counts()', 'EXECUTE') AS anon_execute,
        has_function_privilege('authenticated', 'public.sync_user_follow_counts()', 'EXECUTE') AS authenticated_execute,
        has_function_privilege('service_role', 'public.sync_user_follow_counts()', 'EXECUTE') AS service_execute
    `);
    expect(privileges.rows).toEqual([{
      anon_execute: false,
      authenticated_execute: false,
      service_execute: true,
    }]);
  });

  it("keeps the existing follow-graph privileges and flags intact", async () => {
    const row = await db.query(`
      SELECT
        has_table_privilege('service_role', 'public.user_follows', 'SELECT') AS service_select,
        has_table_privilege('service_role', 'public.user_follows', 'INSERT') AS service_insert,
        has_table_privilege('anon', 'public.user_follows', 'SELECT') AS anon_select
    `);
    expect(row.rows).toEqual([{ service_select: true, service_insert: false, anon_select: false }]);
    const flag = await db.query(
      "SELECT enabled FROM public.server_feature_flags WHERE name = 'following_feed_v1'",
    );
    expect(flag.rows).toEqual([{ enabled: false }]);
  });

  it("is replay-safe (re-running the migration does not error)", async () => {
    const migrationSql = await readFile(
      "supabase/migrations/20261217090000_user_follows_count_sync_v1.sql",
      "utf8",
    );
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    await db.exec(migrationSql);
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });
  });

  it("serializes per-profile recount with an advisory lock in deterministic order", async () => {
    const sql = await readFile(
      "supabase/migrations/20261217090000_user_follows_count_sync_v1.sql",
      "utf8",
    );
    // Without the per-profile lock two concurrent follows into the same target
    // can each count the pre-commit state and write the same lower number.
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("hashtextextended('user_follow_counts:' || first_id::text, 0)");
    expect(sql).toContain("hashtextextended('user_follow_counts:' || second_id::text, 0)");
    // Locks are taken in ascending id order so the two endpoint updates can
    // never deadlock against each other.
    expect(sql).toContain("IF follower < following THEN");
  });

  it("keeps zero counts for both endpoints after the edge is removed twice", async () => {
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, false)", [alice, bob]);
    // Second delete is a no-op on the graph but the trigger still runs on the
    // legacy-style duplicate attempt through direct SQL; counts must stay 0.
    await db.query("DELETE FROM public.user_follows WHERE follower_id = $1 AND following_id = $2", [alice, bob]);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 0 });
    expect(await counts(bob)).toEqual({ follower_count: 0, following_count: 0 });
  });
});
