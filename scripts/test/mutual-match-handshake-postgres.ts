import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Pool, type PoolClient } from "pg";

/**
 * Two-account mutual-match handshake acceptance on a real PostgreSQL 17.
 *
 * Applies all four source-only migrations in exact order onto an empty
 * dedicated database (the same safety contract as the follow-counts
 * acceptance: refuse anything that is not a fresh scratch database), then
 * proves consent defaults, atomic opt-out and the bilateral handshake contract:
 *   - initiate → other-side confirm moves trust +0.05 each side, capped 1.0,
 *     EXACTLY ONCE — including when both sides click concurrently
 *   - bilateral blocks refuse before any write; self-handshakes raise
 *   - no account is matchable before explicit opt-in; opt-out clears derived
 *     signals and pending handshakes while preserving confirmed history
 *   - EMA, H3 and activity writes fail closed after opt-out
 *   - browser roles hold no grants, RLS is on with zero policies, every
 *     sensitive RPC is service-role only, and the release flag stays default-off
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

const MIGRATIONS = [
  "supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql",
  "supabase/migrations/20261218130000_mutual_match_signals_v1.sql",
  "supabase/migrations/20261218140000_mutual_match_handshakes_v1.sql",
  "supabase/migrations/20261218150000_mutual_match_explicit_opt_in_v1.sql",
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

async function setConsent(userId: string, enabled: boolean): Promise<boolean> {
  return asService(async (client) => {
    const result = await client.query<{ changed: boolean }>(
      "SELECT public.set_mutual_match_opt_in_v1($1::uuid, $2::boolean) AS changed",
      [userId, enabled],
    );
    return result.rows[0].changed;
  });
}

async function testExplicitConsentDefaultsAndOptIn(): Promise<void> {
  const defaults = await pool.query<{ opted_out: number; column_default: string; nullable: string }>(`
    SELECT
      (SELECT count(*)::int FROM public.profiles WHERE mutual_match_opt_in = false) AS opted_out,
      (SELECT column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles'
          AND column_name = 'mutual_match_opt_in') AS column_default,
      (SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles'
          AND column_name = 'mutual_match_opt_in') AS nullable
  `);
  assert.equal(defaults.rows[0].opted_out, 6, "every pre-existing account must start opted out");
  assert.match(defaults.rows[0].column_default, /false/);
  assert.equal(defaults.rows[0].nullable, "NO");
  assert.equal(await handshake(CALLER, NEIGHBOR), "not_available", "no handshake before explicit bilateral opt-in");

  for (const userId of [CALLER, NEIGHBOR, BLOCKER, STRANGER, RACER_A, RACER_B]) {
    assert.equal(await setConsent(userId, true), true, `explicit opt-in should update ${userId}`);
  }

  // Mutual-match consent is independent of public people-search visibility.
  await pool.query(
    "UPDATE public.profiles SET is_discoverable = false WHERE id IN ($1, $2)",
    [CALLER, NEIGHBOR],
  );
  await pool.query(
    "UPDATE public.profiles SET offers_tags = ARRAY['design'], needs_tags = ARRAY['research'] WHERE id = $1",
    [CALLER],
  );
  await pool.query(
    "UPDATE public.profiles SET offers_tags = ARRAY['research'], needs_tags = ARRAY['design'] WHERE id = $1",
    [NEIGHBOR],
  );
  const candidateIds = await asService(async (client) => {
    const result = await client.query<{ id: string }>(
      "SELECT public.mutual_match_candidates_v1($1::uuid, ARRAY[]::text[], ARRAY[]::text[], 20) AS id",
      [CALLER],
    );
    return result.rows.map((row) => row.id);
  });
  assert.ok(candidateIds.includes(NEIGHBOR), "an opted-in hidden profile must remain matchable");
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
    [[CALLER, NEIGHBOR, BLOCKER, STRANGER, RACER_A, RACER_B]],
  );
  await pool.query(
    "INSERT INTO public.profiles(id, username) SELECT id, 'handshake-' || replace(id::text, '-', '') FROM auth.users",
  );
  for (const migration of MIGRATIONS) {
    await pool.query(await readFile(migration, "utf8"));
  }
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

async function testOptOutClearsSignalsAndRevokesPendingHandshake(): Promise<void> {
  await pool.query(
    `UPDATE public.profiles
        SET comm_vector = ARRAY[0.1, 0.2, 0.3, 0.4]::real[],
            hourly_activity = array_fill(2, ARRAY[24]),
            h3_res8 = '887a6e42ddfffff',
            h3_res6 = '867f0000fffffff'
      WHERE id = $1`,
    [CALLER],
  );
  await asService(async (client) => {
    await client.query(
      `INSERT INTO public.mutual_handshakes
        (user_low_id, user_high_id, initiated_by, status)
       VALUES ($1, $2, $1, 'pending')`,
      [CALLER, BLOCKER],
    );
  });

  assert.equal(await setConsent(CALLER, false), true);
  const profile = await pool.query<{
    mutual_match_opt_in: boolean;
    comm_vector: number[] | null;
    hourly_activity: number[];
    h3_res8: string | null;
    h3_res6: string | null;
  }>(
    "SELECT mutual_match_opt_in, comm_vector, hourly_activity, h3_res8, h3_res6 FROM public.profiles WHERE id = $1",
    [CALLER],
  );
  assert.equal(profile.rows[0].mutual_match_opt_in, false);
  assert.equal(profile.rows[0].comm_vector, null);
  assert.deepEqual(profile.rows[0].hourly_activity, Array(24).fill(0));
  assert.equal(profile.rows[0].h3_res8, null);
  assert.equal(profile.rows[0].h3_res6, null);
  assert.equal(await handshakeRow(CALLER, BLOCKER), undefined, "opt-out must remove pending handshakes");
  assert.equal((await handshakeRow(CALLER, NEIGHBOR))?.status, "confirmed", "confirmed history must remain");
  assert.equal(await handshake(CALLER, NEIGHBOR), "not_available", "opt-out must block new handshake actions");

  const commWrite = await asService(async (client) => {
    const result = await client.query<{ changed: boolean }>(
      "SELECT public.record_mutual_match_comm_vector_v1($1::uuid, ARRAY[0.5,0.5,0.5,0.5]::real[], 0.2) AS changed",
      [CALLER],
    );
    return result.rows[0].changed;
  });
  assert.equal(commWrite, false, "in-flight stylometry must not restore signals after opt-out");

  const h3Write = await asService(async (client) => {
    const result = await client.query<{ outcome: string }>(
      "SELECT public.set_mutual_match_h3_cells_v1($1::uuid, $2::text, $3::text) AS outcome",
      [CALLER, "887a6e42ddfffff", "867f0000fffffff"],
    );
    return result.rows[0].outcome;
  });
  assert.equal(h3Write, "consent_required", "location writes must fail after opt-out");

  const activityWrite = await asService(async (client) => {
    const result = await client.query<{ changed: boolean }>(
      "SELECT public.bump_hourly_activity($1::uuid, 9::smallint) AS changed",
      [CALLER],
    );
    return result.rows[0].changed;
  });
  assert.equal(activityWrite, false, "activity writes must fail after opt-out");

  const candidates = await asService(async (client) => {
    const result = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.mutual_match_candidates_v1($1::uuid, ARRAY[]::text[], ARRAY[]::text[], 20)",
      [CALLER],
    );
    return result.rows[0].count;
  });
  assert.equal(candidates, "0", "opted-out caller must not enumerate candidates");
}

async function testLeastPrivilegeAndDefaultOff(): Promise<void> {
  const privileges = await pool.query<{
    anonExecute: boolean;
    authenticatedExecute: boolean;
    serviceExecute: boolean;
    consentAnonExecute: boolean;
    consentAuthenticatedExecute: boolean;
    consentServiceExecute: boolean;
    commAuthenticatedExecute: boolean;
    commServiceExecute: boolean;
    h3AuthenticatedExecute: boolean;
    h3ServiceExecute: boolean;
    browserConsentColumn: boolean;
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
      has_function_privilege('anon', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS "consentAnonExecute",
      has_function_privilege('authenticated', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS "consentAuthenticatedExecute",
      has_function_privilege('service_role', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS "consentServiceExecute",
      has_function_privilege('authenticated', 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS "commAuthenticatedExecute",
      has_function_privilege('service_role', 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS "commServiceExecute",
      has_function_privilege('authenticated', 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS "h3AuthenticatedExecute",
      has_function_privilege('service_role', 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS "h3ServiceExecute",
      has_column_privilege('authenticated', 'public.profiles', 'mutual_match_opt_in', 'SELECT') AS "browserConsentColumn",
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
  assert.equal(row.consentAnonExecute, false, "anon must not change mutual-match consent");
  assert.equal(row.consentAuthenticatedExecute, false, "authenticated must not bypass the consent transition");
  assert.equal(row.consentServiceExecute, true, "service_role must change mutual-match consent");
  assert.equal(row.commAuthenticatedExecute, false, "browser roles must not write communication signals");
  assert.equal(row.commServiceExecute, true, "service_role must write communication signals");
  assert.equal(row.h3AuthenticatedExecute, false, "browser roles must not write H3 signals");
  assert.equal(row.h3ServiceExecute, true, "service_role must write H3 signals");
  assert.equal(row.browserConsentColumn, false, "browser roles must not read the consent column directly");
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
    await testExplicitConsentDefaultsAndOptIn();
    await testHandshakeLifecycle();
    await testConcurrentConfirmIsExactlyOnce();
    await testOptOutClearsSignalsAndRevokesPendingHandshake();
    await testLeastPrivilegeAndDefaultOff();
    process.stdout.write(
      "PASS: PostgreSQL 17 mutual-match consent defaults, bilateral handshake, concurrent trust, opt-out purge, atomic signals, ACLs and default-off gate.\n",
    );
  } finally {
    await pool.end();
  }
}

await main();
