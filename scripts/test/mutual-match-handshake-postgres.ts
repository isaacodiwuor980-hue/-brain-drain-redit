import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Pool, type PoolClient } from "pg";

/**
 * Two-account mutual-match handshake acceptance on a real PostgreSQL 17.
 *
 * Applies the four source-only migrations in their exact order onto an
 * empty dedicated database (the same safety contract as the follow-counts
 * acceptance: refuse anything that is not a fresh scratch database), then
 * proves the bilateral Confirm Mutual Help contract against a real server:
 *   - non-opted-in pairs refuse with not_available until explicit opt-in
 *   - initiate → other-side confirm moves trust +0.05 each side, capped 1.0,
 *     EXACTLY ONCE — including when both sides click concurrently
 *   - bilateral blocks refuse before any write; self-handshakes raise
 *   - browser roles hold no grants, RLS is on with zero policies, the RPCs
 *     are service-role only, and the release flag stays default-off
 *
 * Run:
 *   PG_TEST_URL=postgres://.../mindspool_mutual_match_contract \
 *     npm run test:postgres:mutual-match-handshake
 * CI runs this on a postgres:17-alpine service.
 */

const connectionString = process.env.PG_TEST_URL;
if (!connectionString) throw new Error("PG_TEST_URL is required");
const pool = new Pool({
  connectionString,
  max: 4,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 5_000,
});

const CALLER = "00000000-0000-4000-8000-000000000001";
const NEIGHBOR = "00000000-0000-4000-8000-000000000002";
const BLOCKER = "00000000-0000-4000-8000-000000000003";
const STRANGER = "00000000-0000-4000-8000-000000000004";
const RACER_A = "00000000-0000-4000-8000-000000000005";
const RACER_B = "00000000-0000-4000-8000-000000000006";
const LIMIT_USER = "00000000-0000-4000-8000-000000000007";
const LIMIT_PARTNER_A = "00000000-0000-4000-8000-000000000008";
const LIMIT_PARTNER_B = "00000000-0000-4000-8000-000000000009";
const LIMIT_PARTNER_C = "00000000-0000-4000-8000-00000000000a";
const NEW_USER = "00000000-0000-4000-8000-00000000000b";
const NEW_PARTNER = "00000000-0000-4000-8000-00000000000c";

const MIGRATIONS = [
  "supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql",
  "supabase/migrations/20261218130000_mutual_match_signals_v1.sql",
  "supabase/migrations/20261218140000_mutual_match_handshakes_v1.sql",
  "supabase/migrations/20261218150000_mutual_match_explicit_opt_in_v1.sql",
  "supabase/migrations/20261228111211_mutual_match_candidates_v2.sql",
  "supabase/migrations/20261228111229_handshake_trust_limits_v1.sql",
  "supabase/proposals/20261229100000_handshake_trust_limits_concurrency_v1.sql",
  "supabase/proposals/20261229110000_mutual_match_privacy_independence_v1.sql",
  "supabase/proposals/20261229120000_mutual_match_atomic_signal_writes_v1.sql",
];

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

async function handshake(caller: string, other: string): Promise<string> {
  return asService(async (client) => {
    const result = await client.query<{ result: string }>(
      "SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS result",
      [caller, other],
    );
    return result.rows[0].result;
  });
}

async function trust(userId: string): Promise<number> {
  const result = await pool.query<{ trust_score: string | number }>(
    "SELECT trust_score FROM public.profiles WHERE id = $1",
    [userId],
  );
  assert.equal(result.rows.length, 1, `profile row must exist for ${userId}`);
  return Number(result.rows[0].trust_score);
}

async function handshakeRow(low: string, high: string): Promise<{ status: string; confirmed_at: Date | null } | undefined> {
  const result = await pool.query<{ status: string; confirmed_at: Date | null }>(
    "SELECT status, confirmed_at FROM public.mutual_handshakes WHERE user_low_id = $1 AND user_high_id = $2",
    [low, high],
  );
  return result.rows[0];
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
      enabled boolean NOT NULL DEFAULT false
    );
    CREATE TABLE public.profiles(
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text NOT NULL UNIQUE,
      bio text NOT NULL DEFAULT '',
      is_discoverable boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.user_blocks(
      blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id <> blocked_id)
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_blocks TO service_role;
  `);
  await pool.query(
    "INSERT INTO auth.users(id) SELECT unnest($1::uuid[])",
    [[CALLER, NEIGHBOR, BLOCKER, STRANGER, RACER_A, RACER_B, LIMIT_USER, LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C, NEW_USER, NEW_PARTNER]],
  );
  await pool.query(
    "INSERT INTO public.profiles(id, username) SELECT id, 'handshake-' || replace(id::text, '-', '') FROM auth.users",
  );
  await pool.query("UPDATE public.profiles SET created_at = now() - interval '31 days'");
  for (const migration of MIGRATIONS) {
    await pool.query(await readFile(migration, "utf8"));
  }
  assert.equal(await handshake(CALLER, NEIGHBOR), "not_available", "non-opted-in users must stay unavailable");
  await asService(async (client) => {
    for (const userId of [CALLER, NEIGHBOR, BLOCKER, STRANGER, RACER_A, RACER_B, LIMIT_USER, LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C, NEW_USER, NEW_PARTNER]) {
      const ok = await client.query<{ changed: boolean }>(
        "SELECT public.set_mutual_match_opt_in_v1($1::uuid, true) AS changed",
        [userId],
      );
      assert.equal(ok.rows[0].changed, true);
    }
  });
}

async function testHandshakeLifecycle(): Promise<void> {
  // 1. One side initiates — pending, no trust movement.
  assert.equal(await handshake(CALLER, NEIGHBOR), "initiated");
  let row = await handshakeRow(CALLER, NEIGHBOR);
  assert.equal(row?.status, "pending");
  assert.equal(row?.confirmed_at, null);
  assert.equal(await trust(CALLER), 0.5, "initiating must not move trust");
  assert.equal(await trust(NEIGHBOR), 0.5, "initiating must not move trust");

  // 2. Repeat from the same side is idempotent — still no trust movement.
  assert.equal(await handshake(CALLER, NEIGHBOR), "already_pending");
  assert.equal(await trust(CALLER), 0.5);

  // 3. The OTHER side's click confirms: exactly +0.05 each, capped table state.
  assert.equal(await handshake(NEIGHBOR, CALLER), "confirmed");
  row = await handshakeRow(CALLER, NEIGHBOR);
  assert.equal(row?.status, "confirmed");
  assert.notEqual(row?.confirmed_at, null);
  assert.equal(await trust(CALLER), 0.55);
  assert.equal(await trust(NEIGHBOR), 0.55);

  // 4. Further clicks from either direction never bump again.
  assert.equal(await handshake(CALLER, NEIGHBOR), "already_confirmed");
  assert.equal(await handshake(NEIGHBOR, CALLER), "already_confirmed");
  assert.equal(await trust(CALLER), 0.55, "trust must move exactly once per pair");
  assert.equal(await trust(NEIGHBOR), 0.55);

  // 5. Bilateral blocks refuse before any write.
  await pool.query(
    "INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)",
    [BLOCKER, STRANGER],
  );
  assert.equal(await handshake(STRANGER, BLOCKER), "blocked");
  assert.equal(await handshake(BLOCKER, STRANGER), "blocked");
  assert.equal(await handshakeRow(BLOCKER, STRANGER), undefined, "blocked pair must leave no row");
  assert.equal(await trust(BLOCKER), 0.5);
  assert.equal(await trust(STRANGER), 0.5);

  // 6. The confirming bump is capped at 1.0.
  await pool.query("UPDATE public.profiles SET trust_score = 0.98 WHERE id = $1", [CALLER]);
  assert.equal(await handshake(STRANGER, CALLER), "initiated");
  assert.equal(await handshake(CALLER, STRANGER), "confirmed");
  assert.equal(await trust(CALLER), 1, "trust must cap at 1.0");
  assert.equal(await trust(STRANGER), 0.55);

  // 7. Self-handshakes raise instead of writing.
  await assert.rejects(handshake(CALLER, CALLER), /distinct user ids/);
}

async function testConcurrentConfirmIsExactlyOnce(): Promise<void> {
  // racerA initiates; both sides click at the same moment. The row lock
  // serializes the pending→confirmed transition, so exactly one call may
  // report the confirming bump and both trusts must land on 0.55.
  assert.equal(await handshake(RACER_A, RACER_B), "initiated");
  const [first, second] = await Promise.all([
    handshake(RACER_B, RACER_A), // the counterparty's confirm
    handshake(RACER_A, RACER_B), // the initiator's racing re-click
  ]);
  const outcomes = [first, second].sort();
  assert.deepEqual(
    outcomes,
    ["already_confirmed", "confirmed"],
    `exactly one racing call must perform the bump, got ${first}/${second}`,
  );
  const row = await handshakeRow(RACER_A, RACER_B);
  assert.equal(row?.status, "confirmed");
  assert.notEqual(row?.confirmed_at, null);
  assert.equal(await trust(RACER_A), 0.55, "concurrent confirms must bump exactly once");
  assert.equal(await trust(RACER_B), 0.55, "concurrent confirms must bump exactly once");
}

async function testCandidateV2AndDiscoverability(): Promise<void> {
  await asService(async (client) => {
    await client.query(
      `UPDATE public.profiles
          SET offers_tags = ARRAY['design'], needs_tags = ARRAY['research']
        WHERE id = $1`,
      [NEIGHBOR],
    );
    await client.query(
      `UPDATE public.profiles
          SET offers_tags = ARRAY['research'], needs_tags = ARRAY['design']
        WHERE id = $1`,
      [CALLER],
    );
    const matched = await client.query<{ candidate: string }>(
      `SELECT public.mutual_match_candidates_v2(
         $1::uuid, ARRAY['research']::text[], ARRAY['design']::text[],
         ARRAY[]::text[], ARRAY[]::text[], 10
       ) AS candidate`,
      [CALLER],
    );
    assert.ok(matched.rows.some((row) => row.candidate === NEIGHBOR));
    await client.query("UPDATE public.profiles SET is_discoverable = false WHERE id = $1", [NEIGHBOR]);
    const hidden = await client.query<{ candidate: string }>(
      `SELECT public.mutual_match_candidates_v2(
         $1::uuid, ARRAY['research']::text[], ARRAY['design']::text[],
         ARRAY[]::text[], ARRAY[]::text[], 10
       ) AS candidate`,
      [CALLER],
    );
    assert.ok(hidden.rows.some((row) => row.candidate === NEIGHBOR), "public people-search opt-out must not hide mutual-match candidates");
    await client.query("UPDATE public.profiles SET is_discoverable = true WHERE id = $1", [NEIGHBOR]);
  });
}

async function testAccountAgeAndConcurrentRollingTrustLimit(): Promise<void> {
  await pool.query(
    `UPDATE public.profiles
        SET created_at = now() - interval '29 days', trust_score = 0.50, is_discoverable = false
      WHERE id IN ($1, $2)`,
    [NEW_USER, NEW_PARTNER],
  );
  assert.equal(await handshake(NEW_USER, NEW_PARTNER), "initiated");
  assert.equal(await handshake(NEW_PARTNER, NEW_USER), "confirmed");
  assert.equal(await trust(NEW_USER), 0.5, "accounts younger than 30 days must not gain trust");
  assert.equal(await trust(NEW_PARTNER), 0.5, "accounts younger than 30 days must not gain trust");

  await pool.query(
    `UPDATE public.profiles
        SET created_at = now() - interval '31 days', trust_score = 0.50
      WHERE id IN ($1, $2, $3, $4)`,
    [LIMIT_USER, LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C],
  );
  const partners = [LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C];
  for (const partner of partners) {
    assert.equal(await handshake(LIMIT_USER, partner), "initiated");
  }
  const results = await Promise.all(partners.map((partner) => handshake(partner, LIMIT_USER)));
  assert.deepEqual(results.sort(), ["confirmed", "confirmed", "confirmed"]);
  assert.equal(await trust(LIMIT_USER), 0.6, "concurrent confirmations must not exceed two weekly trust bumps");
  for (const partner of partners) {
    assert.equal(await trust(partner), 0.55, "each partner has only one eligible confirmation");
  }
}

async function testAtomicSignalConsentRace(): Promise<void> {
  await asService(async (client) => {
    await client.query(
      `UPDATE public.profiles
          SET mutual_match_opt_in = true,
              comm_vector = NULL,
              hourly_activity = array_fill(0, ARRAY[24]),
              h3_res8 = NULL,
              h3_res6 = NULL
        WHERE id = $1`,
      [NEW_USER],
    );
  });

  await Promise.all([
    asService(async (client) => client.query(
      "SELECT public.record_mutual_match_comm_vector_v1($1::uuid, $2::real[], 0.2)",
      [NEW_USER, [0.1, 0.2, 0.3, 0.4]],
    )),
    asService(async (client) => client.query(
      "SELECT public.set_mutual_match_h3_cells_v1($1::uuid, $2::text, $3::text)",
      [NEW_USER, "887a6e42ddfffff", "867f0000fffffff"],
    )),
    asService(async (client) => client.query(
      "SELECT public.set_mutual_match_opt_in_v1($1::uuid, false)",
      [NEW_USER],
    )),
  ]);

  const result = await pool.query<{
    mutual_match_opt_in: boolean;
    comm_vector: number[] | null;
    hourly_activity: number[];
    h3_res8: string | null;
    h3_res6: string | null;
  }>(
    `SELECT mutual_match_opt_in, comm_vector, hourly_activity, h3_res8, h3_res6
       FROM public.profiles WHERE id = $1`,
    [NEW_USER],
  );
  assert.equal(result.rows[0].mutual_match_opt_in, false);
  assert.equal(result.rows[0].comm_vector, null, "opt-out must win any in-flight EMA write");
  assert.deepEqual(result.rows[0].hourly_activity, Array(24).fill(0));
  assert.equal(result.rows[0].h3_res8, null, "opt-out must win any in-flight location write");
  assert.equal(result.rows[0].h3_res6, null);
}

async function testLeastPrivilegeAndDefaultOff(): Promise<void> {
  const privileges = await pool.query<{
    anonExecute: boolean;
    authenticatedExecute: boolean;
    serviceExecute: boolean;
    anonOptInExecute: boolean;
    authenticatedOptInExecute: boolean;
    serviceOptInExecute: boolean;
    anonCandidateExecute: boolean;
    authenticatedCandidateExecute: boolean;
    serviceCandidateExecute: boolean;
    anonSignalExecute: boolean;
    authenticatedSignalExecute: boolean;
    serviceSignalExecute: boolean;
    anonLocationExecute: boolean;
    authenticatedLocationExecute: boolean;
    serviceLocationExecute: boolean;
    browserTable: boolean;
    serviceTable: boolean;
    browserTagColumn: boolean;
    rls: boolean;
    policies: number;
    flags: number;
  }>(`
    SELECT
      has_function_privilege('anon', 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE') AS "anonExecute",
      has_function_privilege('authenticated', 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE') AS "authenticatedExecute",
      has_function_privilege('service_role', 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE') AS "serviceExecute",
      has_function_privilege('anon', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS "anonOptInExecute",
      has_function_privilege('authenticated', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS "authenticatedOptInExecute",
      has_function_privilege('service_role', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS "serviceOptInExecute",
      has_function_privilege('anon', 'public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)', 'EXECUTE') AS "anonCandidateExecute",
      has_function_privilege('authenticated', 'public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)', 'EXECUTE') AS "authenticatedCandidateExecute",
      has_function_privilege('service_role', 'public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)', 'EXECUTE') AS "serviceCandidateExecute",
      has_function_privilege('anon', 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS "anonSignalExecute",
      has_function_privilege('authenticated', 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS "authenticatedSignalExecute",
      has_function_privilege('service_role', 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS "serviceSignalExecute",
      has_function_privilege('anon', 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS "anonLocationExecute",
      has_function_privilege('authenticated', 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS "authenticatedLocationExecute",
      has_function_privilege('service_role', 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS "serviceLocationExecute",
      has_table_privilege('authenticated', 'public.mutual_handshakes', 'SELECT') AS "browserTable",
      has_table_privilege('service_role', 'public.mutual_handshakes', 'UPDATE') AS "serviceTable",
      has_column_privilege('anon', 'public.profiles', 'offers_tags', 'SELECT') AS "browserTagColumn",
      (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mutual_handshakes'::regclass) AS rls,
      (SELECT count(*)::int FROM pg_policies WHERE tablename = 'mutual_handshakes') AS policies,
      (SELECT count(*)::int FROM public.server_feature_flags
        WHERE name = 'mutual_match_v1' AND enabled = false) AS flags
  `);
  const row = privileges.rows[0];
  assert.equal(row.anonExecute, false, "anon must not execute the handshake RPC");
  assert.equal(row.authenticatedExecute, false, "authenticated must not execute the handshake RPC");
  assert.equal(row.serviceExecute, true, "service_role must execute the handshake RPC");
  assert.equal(row.anonOptInExecute, false, "anon must not execute the opt-in RPC");
  assert.equal(row.authenticatedOptInExecute, false, "authenticated must not execute the opt-in RPC");
  assert.equal(row.serviceOptInExecute, true, "service_role must execute the opt-in RPC");
  assert.equal(row.anonCandidateExecute, false, "anon must not execute candidate RPC");
  assert.equal(row.authenticatedCandidateExecute, false, "authenticated must not execute candidate RPC");
  assert.equal(row.serviceCandidateExecute, true, "service_role must execute candidate RPC");
  assert.equal(row.anonSignalExecute, false, "anon must not execute signal RPC");
  assert.equal(row.authenticatedSignalExecute, false, "authenticated must not execute signal RPC");
  assert.equal(row.serviceSignalExecute, true, "service_role must execute signal RPC");
  assert.equal(row.anonLocationExecute, false, "anon must not execute location RPC");
  assert.equal(row.authenticatedLocationExecute, false, "authenticated must not execute location RPC");
  assert.equal(row.serviceLocationExecute, true, "service_role must execute location RPC");
  assert.equal(row.browserTable, false, "browser roles must not read handshake rows");
  assert.equal(row.serviceTable, true, "service_role must manage handshake rows");
  assert.equal(row.browserTagColumn, false, "browser roles must not read tag columns directly");
  assert.equal(row.rls, true, "handshake table must have RLS enabled");
  assert.equal(row.policies, 0, "handshake table must ship with zero policies (fail closed)");
  assert.equal(row.flags, 1, "the mutual_match_v1 release flag must remain default-off");
}

async function main(): Promise<void> {
  try {
    await setup();
    await testHandshakeLifecycle();
    await testConcurrentConfirmIsExactlyOnce();
    await testCandidateV2AndDiscoverability();
    await testAccountAgeAndConcurrentRollingTrustLimit();
    await testAtomicSignalConsentRace();
    await testLeastPrivilegeAndDefaultOff();
    process.stdout.write(
      "PASS: PostgreSQL 17 mutual-match handshake lifecycle, concurrent exactly-once trust, blocks, cap, ACLs and default-off gate.\n",
    );
  } finally {
    await pool.end();
  }
}

await main();
