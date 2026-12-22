import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Pool, type PoolClient } from "pg";

const connectionString = process.env.PG_TEST_URL;
if (!connectionString) throw new Error("PG_TEST_URL is required");
const pool = new Pool({ connectionString, max: 32, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 5_000 });
const target = "00000000-0000-4000-8000-000000000001";
const followers = Array.from({ length: 24 }, (_, index) =>
  "00000000-0000-4000-8000-" + String(index + 2).padStart(12, "0"),
);

async function asService<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE service_role");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function setFollow(followerId: string, following: boolean): Promise<void> {
  await asService(async (client) => {
    await client.query(
      "SELECT public.set_user_follow_v1($1::uuid,$2::uuid,$3::boolean)",
      [followerId, target, following],
    );
  });
}

async function count(sql: string, values: unknown[] = []): Promise<number> {
  const result = await pool.query<{ value: number }>(sql, values);
  return result.rows[0].value;
}

async function requireEmptyDedicatedDatabase(): Promise<void> {
  const state = await pool.query<{ objects: number; authSchema: boolean; testRoles: number }>(`
    SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS objects,
      EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='auth') AS "authSchema",
      (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')) AS "testRoles"
  `);
  const row = state.rows[0];
  if (row.objects !== 0 || row.authSchema || row.testRoles !== 0) {
    throw new Error("Refusing to run: PG_TEST_URL must point to a new, empty, dedicated PostgreSQL database.");
  }
}

async function setup(): Promise<void> {
  await requireEmptyDedicatedDatabase();
  await pool.query(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO PUBLIC;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.server_feature_flags(
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.profiles(
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text NOT NULL UNIQUE,
      follower_count integer NOT NULL DEFAULT 0,
      following_count integer NOT NULL DEFAULT 0
    );
  `);
  await pool.query(
    "INSERT INTO auth.users(id) SELECT unnest($1::uuid[])",
    [[target, ...followers]],
  );
  await pool.query(
    "INSERT INTO public.profiles(id,username) SELECT id,'user-' || row_number() OVER () FROM auth.users",
  );
  await pool.query(await readFile("supabase/migrations/0028_uuid_native_follow_graph.sql", "utf8"));
  await pool.query(await readFile("supabase/migrations/20261217090000_user_follows_count_sync_v1.sql", "utf8"));
}

async function testConcurrentFollowAndUnfollow(): Promise<void> {
  await Promise.all(followers.map((id) => setFollow(id, true)));
  assert.equal(
    await count("SELECT follower_count AS value FROM public.profiles WHERE id=$1", [target]),
    followers.length,
    "concurrent follows into one target must not lose increments",
  );
  for (const id of followers) {
    assert.equal(
      await count("SELECT following_count AS value FROM public.profiles WHERE id=$1", [id]),
      1,
      "each follower's outgoing count must be one",
    );
  }

  await Promise.all(followers.map((id) => setFollow(id, false)));
  assert.equal(
    await count("SELECT follower_count AS value FROM public.profiles WHERE id=$1", [target]),
    0,
    "concurrent unfollows must converge to zero",
  );
  for (const id of followers) {
    assert.equal(
      await count("SELECT following_count AS value FROM public.profiles WHERE id=$1", [id]),
      0,
      "each follower's outgoing count must return to zero",
    );
  }
}

async function testConcurrentDuplicateReplay(): Promise<void> {
  const follower = followers[0];
  await Promise.all(Array.from({ length: 24 }, () => setFollow(follower, true)));
  assert.equal(await count("SELECT count(*)::int AS value FROM public.user_follows WHERE follower_id=$1 AND following_id=$2", [follower, target]), 1);
  assert.equal(await count("SELECT follower_count AS value FROM public.profiles WHERE id=$1", [target]), 1);
  assert.equal(await count("SELECT following_count AS value FROM public.profiles WHERE id=$1", [follower]), 1);
}

async function testLeastPrivilegeAndDefaultOff(): Promise<void> {
  const result = await pool.query<{
    anonExecute: boolean;
    authenticatedExecute: boolean;
    serviceExecute: boolean;
    anonSelect: boolean;
    authenticatedSelect: boolean;
    serviceSelect: boolean;
    browserTriggerExecute: boolean;
    serviceTriggerExecute: boolean;
  }>(`
    SELECT
      has_function_privilege('anon','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS "anonExecute",
      has_function_privilege('authenticated','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS "authenticatedExecute",
      has_function_privilege('service_role','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS "serviceExecute",
      has_table_privilege('anon','public.user_follows','SELECT') AS "anonSelect",
      has_table_privilege('authenticated','public.user_follows','SELECT') AS "authenticatedSelect",
      has_table_privilege('service_role','public.user_follows','SELECT') AS "serviceSelect",
      has_function_privilege('authenticated','public.sync_user_follow_counts()','EXECUTE') AS "browserTriggerExecute",
      has_function_privilege('service_role','public.sync_user_follow_counts()','EXECUTE') AS "serviceTriggerExecute"
  `);
  assert.deepEqual(result.rows[0], {
    anonExecute: false,
    authenticatedExecute: false,
    serviceExecute: true,
    anonSelect: false,
    authenticatedSelect: false,
    serviceSelect: true,
    browserTriggerExecute: false,
    serviceTriggerExecute: true,
  });
  assert.equal(
    await count("SELECT count(*)::int AS value FROM public.server_feature_flags WHERE name='following_feed_v1' AND enabled=false"),
    1,
    "the follow release flag must remain disabled",
  );
}

async function main(): Promise<void> {
  try {
    await setup();
    await testConcurrentFollowAndUnfollow();
    await testConcurrentDuplicateReplay();
    await testLeastPrivilegeAndDefaultOff();
    process.stdout.write("PASS: PostgreSQL 17 UUID follow counter concurrency, replay, ACL and default-off gate.\\n");
  } finally {
    await pool.end();
  }
}

await main();
