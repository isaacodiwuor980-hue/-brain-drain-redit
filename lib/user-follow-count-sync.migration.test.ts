import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const carol = "00000000-0000-4000-8000-000000000003";

let uuidGraphMigration = "";
let countSyncMigration = "";

let db: PGlite;

beforeAll(async () => {
  uuidGraphMigration = await readFile("supabase/migrations/0028_uuid_native_follow_graph.sql", "utf8");
  countSyncMigration = await readFile("supabase/migrations/20261219060000_user_follows_count_sync_v1.sql", "utf8");
});

async function setupUuidGraph() {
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
  await db.exec(uuidGraphMigration);
  // Simulate an edge created before count synchronization existed.
  await db.query(
    "INSERT INTO public.user_follows(follower_id, following_id) VALUES ($1::uuid, $2::uuid)",
    [alice, bob],
  );
  await db.query(
    "UPDATE public.profiles SET follower_count = 99, following_count = 42 WHERE id = $1",
    [alice],
  );
  await db.exec(countSyncMigration);
}

async function counts(id: string) {
  const result = await db.query<{ follower_count: number; following_count: number }>(
    "SELECT follower_count, following_count FROM public.profiles WHERE id = $1",
    [id],
  );
  return result.rows[0];
}

async function resetGraph() {
  await db.query("DELETE FROM public.user_follows");
  await db.query("UPDATE public.profiles SET follower_count = 0, following_count = 0");
}

beforeEach(async () => {
  await setupUuidGraph();
});

afterEach(async () => {
  await db?.close();
});

describe("UUID-native user_follows count synchronization", () => {
  it("backfills counters from pre-existing graph rows", async () => {
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 1 });
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });
  });

  it("keeps both endpoints in sync on follow and unfollow", async () => {
    await resetGraph();
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 1 });
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });

    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, false)", [alice, bob]);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 0 });
    expect(await counts(bob)).toEqual({ follower_count: 0, following_count: 0 });
  });

  it("does not double-count an idempotent re-follow", async () => {
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 1 });
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });
  });

  it("counts several edges independently and tolerates an auth user without a profile", async () => {
    await resetGraph();
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, bob]);
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [alice, carol]);
    await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [carol, bob]);

    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 2 });
    expect(await counts(bob)).toEqual({ follower_count: 2, following_count: 0 });
    expect((await db.query("SELECT 1 FROM public.profiles WHERE id = $1", [carol])).rows).toEqual([]);
  });

  it("does not expose the trigger function to browser or service roles", async () => {
    const privileges = await db.query(`
      SELECT
        has_function_privilege('anon', 'public.sync_user_follow_counts()', 'EXECUTE') AS anon_execute,
        has_function_privilege('authenticated', 'public.sync_user_follow_counts()', 'EXECUTE') AS authenticated_execute,
        has_function_privilege('service_role', 'public.sync_user_follow_counts()', 'EXECUTE') AS service_execute,
        has_function_privilege('postgres', 'public.sync_user_follow_counts()', 'EXECUTE') AS postgres_execute
    `);
    expect(privileges.rows).toEqual([{
      anon_execute: false,
      authenticated_execute: false,
      service_execute: false,
      postgres_execute: true,
    }]);
  });

  it("preserves service-role read-only graph access and the disabled feature flag", async () => {
    const grants = await db.query(`
      SELECT
        has_table_privilege('service_role', 'public.user_follows', 'SELECT') AS service_select,
        has_table_privilege('service_role', 'public.user_follows', 'INSERT') AS service_insert,
        has_table_privilege('anon', 'public.user_follows', 'SELECT') AS anon_select
    `);
    expect(grants.rows).toEqual([{ service_select: true, service_insert: false, anon_select: false }]);
    const flag = await db.query(
      "SELECT enabled FROM public.server_feature_flags WHERE name = 'following_feed_v1'",
    );
    expect(flag.rows).toEqual([{ enabled: false }]);
  });

  it("is replay-safe and recomputes drifted counters again", async () => {
    await db.query(
      "UPDATE public.profiles SET follower_count = 77, following_count = 88 WHERE id = $1",
      [alice],
    );
    await db.exec(countSyncMigration);
    expect(await counts(alice)).toEqual({ follower_count: 0, following_count: 1 });
    expect(await counts(bob)).toEqual({ follower_count: 1, following_count: 0 });
  });

  it("fails closed on the legacy text/followee_id graph without modifying it", async () => {
    const legacy = new PGlite();
    try {
      await legacy.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role BYPASSRLS;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE TABLE public.profiles(
          id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
          follower_count integer NOT NULL DEFAULT 0,
          following_count integer NOT NULL DEFAULT 0
        );
        CREATE TABLE public.user_follows(
          follower_id text NOT NULL,
          followee_id text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY(follower_id, followee_id)
        );
        ALTER TABLE public.user_follows ENABLE ROW LEVEL SECURITY;
      `);
      await expect(legacy.exec(countSyncMigration)).rejects.toThrow(/requires UUID follower_id\/following_id/);
      // The migration intentionally raises inside its transaction; roll it
      // back before inspecting the unchanged legacy table.
      await legacy.exec("ROLLBACK;");
      const columns = await legacy.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='user_follows' ORDER BY ordinal_position",
      );
      expect(columns.rows.map((row) => row.column_name)).toEqual(["follower_id", "followee_id", "created_at"]);
    } finally {
      await legacy.close();
    }
  });

  it("locks endpoint IDs in deterministic order before recomputing", async () => {
    expect(countSyncMigration).toContain("pg_advisory_xact_lock");
    expect(countSyncMigration).toContain("hashtextextended('user_follow_counts:' || first_id::text, 0)");
    expect(countSyncMigration).toContain("hashtextextended('user_follow_counts:' || second_id::text, 0)");
    expect(countSyncMigration).toContain("IF follower < following THEN");
  });
});
