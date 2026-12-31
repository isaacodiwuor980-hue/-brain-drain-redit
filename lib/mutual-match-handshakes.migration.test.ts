import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Pins the mutual-match handshakes migration: pair-normalized table with
 * the safety CHECKs, fail-closed grants + empty-policy RLS, the service-
 * role-only mutual_handshake_v1 RPC (bilateral block guard, exactly-once
 * trust bumps capped at 1.0), and idempotent re-runs.
 *
 * Chains directly on the signals migration — the handshakes migration's
 * preflight requires profiles.trust_score, which the signals migration
 * creates, so applying both proves the Phase 2 -> Phase 3 order.
 */

const SIGNALS_MIGRATION = "supabase/migrations/20261218130000_mutual_match_signals_v1.sql";
const MIGRATION = "supabase/migrations/20261218140000_mutual_match_handshakes_v1.sql";
const CONSENT_MIGRATION = "supabase/migrations/20261218150000_mutual_match_explicit_opt_in_v1.sql";
const CANDIDATES_V2_MIGRATION = "supabase/migrations/20261228111211_mutual_match_candidates_v2.sql";
const TRUST_LIMITS_MIGRATION = "supabase/migrations/20261228111229_handshake_trust_limits_v1.sql";
const TRUST_CONCURRENCY_PROPOSAL = "supabase/proposals/20261229100000_handshake_trust_limits_concurrency_v1.sql";
const PRIVACY_INDEPENDENCE_PROPOSAL = "supabase/proposals/20261229110000_mutual_match_privacy_independence_v1.sql";
const ATOMIC_SIGNAL_PROPOSAL = "supabase/proposals/20261229120000_mutual_match_atomic_signal_writes_v1.sql";
const CALLER = "00000000-0000-4000-8000-000000000001";
const NEIGHBOR = "00000000-0000-4000-8000-000000000002";
const BLOCKER = "00000000-0000-4000-8000-000000000003";
const STRANGER = "00000000-0000-4000-8000-000000000004";
const LIMIT_USER = "00000000-0000-4000-8000-000000000005";
const LIMIT_PARTNER_A = "00000000-0000-4000-8000-000000000006";
const LIMIT_PARTNER_B = "00000000-0000-4000-8000-000000000007";
const LIMIT_PARTNER_C = "00000000-0000-4000-8000-000000000008";
const NEW_USER = "00000000-0000-4000-8000-000000000009";
const NEW_PARTNER = "00000000-0000-4000-8000-00000000000a";

let db: PGlite;
let sql: string;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text NOT NULL UNIQUE,
      bio text NOT NULL DEFAULT '',
      is_discoverable boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      offers_tags text[] NOT NULL DEFAULT '{}',
      needs_tags text[] NOT NULL DEFAULT '{}'
    );
    CREATE TABLE public.user_blocks (
      blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id <> blocked_id)
    );
    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO service_role;
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003'),
      ('00000000-0000-4000-8000-000000000004'),
      ('00000000-0000-4000-8000-000000000005'),
      ('00000000-0000-4000-8000-000000000006'),
      ('00000000-0000-4000-8000-000000000007'),
      ('00000000-0000-4000-8000-000000000008'),
      ('00000000-0000-4000-8000-000000000009'),
      ('00000000-0000-4000-8000-00000000000a');
    INSERT INTO public.profiles(id, username) VALUES
      ('00000000-0000-4000-8000-000000000001', 'caller'),
      ('00000000-0000-4000-8000-000000000002', 'neighbor'),
      ('00000000-0000-4000-8000-000000000003', 'blocker'),
      ('00000000-0000-4000-8000-000000000004', 'stranger'),
      ('00000000-0000-4000-8000-000000000005', 'limit-user'),
      ('00000000-0000-4000-8000-000000000006', 'limit-partner-a'),
      ('00000000-0000-4000-8000-000000000007', 'limit-partner-b'),
      ('00000000-0000-4000-8000-000000000008', 'limit-partner-c'),
      ('00000000-0000-4000-8000-000000000009', 'new-user'),
      ('00000000-0000-4000-8000-00000000000a', 'new-partner');
    UPDATE public.profiles SET created_at = now() - interval '31 days';
  `);
  await db.exec(await readFile(SIGNALS_MIGRATION, "utf8"));
  const handshakeSql = await readFile(MIGRATION, "utf8");
  const consentSql = await readFile(CONSENT_MIGRATION, "utf8");
  const candidatesV2Sql = await readFile(CANDIDATES_V2_MIGRATION, "utf8");
  const trustLimitsSql = await readFile(TRUST_LIMITS_MIGRATION, "utf8");
  const trustConcurrencySql = await readFile(TRUST_CONCURRENCY_PROPOSAL, "utf8");
  const privacyIndependenceSql = await readFile(PRIVACY_INDEPENDENCE_PROPOSAL, "utf8");
  const atomicSignalSql = await readFile(ATOMIC_SIGNAL_PROPOSAL, "utf8");
  sql = `${handshakeSql}\n${consentSql}\n${candidatesV2Sql}\n${trustLimitsSql}\n${trustConcurrencySql}\n${privacyIndependenceSql}\n${atomicSignalSql}`;
  await db.exec(sql);
  await db.exec("UPDATE public.profiles SET mutual_match_opt_in = true");
}, 30000);

afterAll(async () => {
  await db.close();
});

async function handshake(caller: string, other: string): Promise<string> {
  const { rows } = await db.query<{ result: string }>(
    "SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS result",
    [caller, other],
  );
  return rows[0].result;
}

async function trust(userId: string): Promise<number> {
  const { rows } = await db.query<{ trust_score: string | number }>(
    "SELECT trust_score FROM public.profiles WHERE id = $1",
    [userId],
  );
  return Number(rows[0].trust_score);
}

describe("mutual-match handshakes migration", () => {
  it("creates the pair-unique handshake table with all four safety CHECKs", async () => {
    const { rows } = await db.query(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'mutual_handshakes'
        ORDER BY ordinal_position`,
    );
    const columns = rows.map((row) => (row as { column_name: string }).column_name);
    expect(columns).toEqual([
      "user_low_id",
      "user_high_id",
      "initiated_by",
      "status",
      "created_at",
      "confirmed_at",
    ]);

    // Pair order: low < high.
    await expect(
      db.query(
        `INSERT INTO public.mutual_handshakes (user_low_id, user_high_id, initiated_by)
         VALUES ($1, $2, $1)`,
        [NEIGHBOR, CALLER],
      ),
    ).rejects.toThrow(/mutual_handshakes_pair_order_check/);

    // Initiator must be one of the two pair members.
    await expect(
      db.query(
        `INSERT INTO public.mutual_handshakes (user_low_id, user_high_id, initiated_by)
         VALUES ($1, $2, $3)`,
        [CALLER, NEIGHBOR, STRANGER],
      ),
    ).rejects.toThrow(/mutual_handshakes_initiator_check/);

    // status vocabulary.
    await expect(
      db.query(
        `INSERT INTO public.mutual_handshakes
           (user_low_id, user_high_id, initiated_by, status)
         VALUES ($1, $2, $1, 'exploded')`,
        [CALLER, NEIGHBOR],
      ),
    ).rejects.toThrow(/mutual_handshakes_status_check/);

    // confirmed <=> confirmed_at, both directions.
    await expect(
      db.query(
        `INSERT INTO public.mutual_handshakes
           (user_low_id, user_high_id, initiated_by, status)
         VALUES ($1, $2, $1, 'confirmed')`,
        [CALLER, NEIGHBOR],
      ),
    ).rejects.toThrow(/mutual_handshakes_confirmed_at_check/);
    await expect(
      db.query(
        `INSERT INTO public.mutual_handshakes
           (user_low_id, user_high_id, initiated_by, status, confirmed_at)
         VALUES ($1, $2, $1, 'pending', now())`,
        [CALLER, NEIGHBOR],
      ),
    ).rejects.toThrow(/mutual_handshakes_confirmed_at_check/);

    // Duplicate pair rejected.
    await db.query(
      `INSERT INTO public.mutual_handshakes (user_low_id, user_high_id, initiated_by)
       VALUES ($1, $2, $1)`,
      [CALLER, NEIGHBOR],
    );
    await expect(
      db.query(
        `INSERT INTO public.mutual_handshakes (user_low_id, user_high_id, initiated_by)
         VALUES ($1, $2, $2)`,
        [CALLER, NEIGHBOR],
      ),
    ).rejects.toThrow(/duplicate key|mutual_handshakes_pkey/);
    await db.query(
      "DELETE FROM public.mutual_handshakes WHERE user_low_id = $1 AND user_high_id = $2",
      [CALLER, NEIGHBOR],
    );
  });

  it("keeps the table invisible to browser roles: RLS on, zero policies, no grants", async () => {
    const { rows } = await db.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mutual_handshakes'::regclass`,
    );
    expect(rows[0].relrowsecurity).toBe(true);

    const { rows: policies } = await db.query(
      "SELECT * FROM pg_policies WHERE tablename = 'mutual_handshakes'",
    );
    expect(policies).toHaveLength(0);

    for (const role of ["anon", "authenticated"]) {
      for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const { rows: check } = await db.query<{ allowed: boolean }>(
          `SELECT has_table_privilege($1::text, 'public.mutual_handshakes', $2::text) AS allowed`,
          [role, priv],
        );
        expect(check[0].allowed, `${role} must not hold ${priv}`).toBe(false);
      }
    }
    const { rows: service } = await db.query<{ allowed: boolean }>(
      `SELECT has_table_privilege('service_role', 'public.mutual_handshakes', 'UPDATE') AS allowed`,
    );
    expect(service[0].allowed).toBe(true);
  });

  it("creates the high-side index for reverse pair lookups", async () => {
    const { rows } = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'mutual_handshakes'
        ORDER BY indexname`,
    );
    expect(rows.map((row) => row.indexname)).toEqual([
      "mutual_handshakes_pkey",
      "mutual_handshakes_user_high_id_idx",
    ]);
  });

  it("grants the handshake RPC to the service role only", async () => {
    for (const role of ["anon", "authenticated", "public"]) {
      const { rows } = await db.query<{ allowed: boolean }>(
        `SELECT has_function_privilege($1::text, 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE') AS allowed`,
        [role],
      );
      expect(rows[0].allowed, `${role} must not execute the RPC`).toBe(false);
    }
    const { rows } = await db.query<{ allowed: boolean }>(
      `SELECT has_function_privilege('service_role', 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE') AS allowed`,
    );
    expect(rows[0].allowed).toBe(true);
  });

  it("initiates as pending and reports already_pending on a repeat click", async () => {
    expect(await handshake(CALLER, NEIGHBOR)).toBe("initiated");
    const { rows } = await db.query<{
      status: string;
      initiated_by: string;
      confirmed_at: string | null;
    }>(
      `SELECT status, initiated_by, confirmed_at FROM public.mutual_handshakes
        WHERE user_low_id = $1 AND user_high_id = $2`,
      [CALLER, NEIGHBOR],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("pending");
    expect(rows[0].initiated_by).toBe(CALLER);
    expect(rows[0].confirmed_at).toBeNull();

    expect(await handshake(CALLER, NEIGHBOR)).toBe("already_pending");
    expect(await trust(CALLER)).toBeCloseTo(0.5, 10);
    expect(await trust(NEIGHBOR)).toBeCloseTo(0.5, 10);
  });

  it("confirms only from the other side and bumps trust +0.05 exactly once, capped at 1.0", async () => {
    // Neighbor's click settles the pair: both sides gain 0.05 (0.50 -> 0.55).
    expect(await handshake(NEIGHBOR, CALLER)).toBe("confirmed");
    expect(await trust(CALLER)).toBeCloseTo(0.55, 10);
    expect(await trust(NEIGHBOR)).toBeCloseTo(0.55, 10);

    const { rows } = await db.query<{ status: string; confirmed_at: string | null }>(
      `SELECT status, confirmed_at FROM public.mutual_handshakes
        WHERE user_low_id = $1 AND user_high_id = $2`,
      [CALLER, NEIGHBOR],
    );
    expect(rows[0].status).toBe("confirmed");
    expect(rows[0].confirmed_at).not.toBeNull();

    // Further clicks (either direction) are no-ops — trust never moves again.
    expect(await handshake(CALLER, NEIGHBOR)).toBe("already_confirmed");
    expect(await handshake(NEIGHBOR, CALLER)).toBe("already_confirmed");
    expect(await trust(CALLER)).toBeCloseTo(0.55, 10);
    expect(await trust(NEIGHBOR)).toBeCloseTo(0.55, 10);
  });

  it("caps the confirming bump at 1.0", async () => {
    await db.query("UPDATE public.profiles SET trust_score = 0.98 WHERE id = $1", [CALLER]);
    expect(await handshake(STRANGER, CALLER)).toBe("initiated");
    expect(await handshake(CALLER, STRANGER)).toBe("confirmed");
    expect(await trust(CALLER)).toBeCloseTo(1.0, 10);
    // The untouched side still moves a normal step.
    expect(await trust(STRANGER)).toBeCloseTo(0.55, 10);
    await db.query("UPDATE public.profiles SET trust_score = 0.50 WHERE id = $1", [CALLER]);
  });

  it("refuses handshakes across a bilateral block without writing a row", async () => {
    await db.query("INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)", [
      BLOCKER,
      STRANGER,
    ]);
    expect(await handshake(STRANGER, BLOCKER)).toBe("blocked");
    expect(await handshake(BLOCKER, STRANGER)).toBe("blocked");
    const { rows } = await db.query(
      `SELECT 1 FROM public.mutual_handshakes
        WHERE user_low_id = $1 AND user_high_id = $2`,
      [BLOCKER, STRANGER],
    );
    expect(rows).toHaveLength(0);
    expect(await trust(BLOCKER)).toBeCloseTo(0.5, 10);
    expect(await trust(STRANGER)).toBeCloseTo(0.55, 10); // unaffected by the blocked attempt
  });

  it("defaults every profile to no mutual-match consent and grants the transition RPC only to service_role", async () => {
    const { rows } = await db.query<{ column_default: string }>(
      `SELECT column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles'
          AND column_name = 'mutual_match_opt_in'`,
    );
    expect(rows[0].column_default).toMatch(/false/);
    const privileges = await db.query<{ allowed: boolean }>(
      `SELECT has_function_privilege($1::text, 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS allowed`,
      ["authenticated"],
    );
    expect(privileges.rows[0].allowed).toBe(false);
    const service = await db.query<{ allowed: boolean }>(
      `SELECT has_function_privilege('service_role', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE') AS allowed`,
    );
    expect(service.rows[0].allowed).toBe(true);
  });

  it("filters mutual-match candidates and activity writes by explicit consent", async () => {
    await db.query(
      `UPDATE public.profiles
          SET offers_tags = ARRAY['design'], needs_tags = ARRAY['research']
        WHERE id = $1`,
      [NEIGHBOR],
    );
    await db.query(
      `UPDATE public.profiles
          SET offers_tags = ARRAY['research'], needs_tags = ARRAY['design']
        WHERE id = $1`,
      [CALLER],
    );
    await db.query("UPDATE public.profiles SET mutual_match_opt_in = false WHERE id = $1", [STRANGER]);
    const candidates = await db.query<{ mutual_match_candidates_v1: string }>(
      "SELECT public.mutual_match_candidates_v1($1::uuid, ARRAY['research']::text[], ARRAY['design']::text[], 10) AS mutual_match_candidates_v1",
      [CALLER],
    );
    expect(candidates.rows.map((row) => row.mutual_match_candidates_v1)).toContain(NEIGHBOR);
    expect(candidates.rows.map((row) => row.mutual_match_candidates_v1)).not.toContain(STRANGER);

    await db.query("UPDATE public.profiles SET mutual_match_opt_in = false, hourly_activity = array_fill(0, ARRAY[24]) WHERE id = $1", [CALLER]);
    const denied = await db.query<{ bumped: boolean }>(
      "SELECT public.bump_hourly_activity($1::uuid, 5::smallint) AS bumped",
      [CALLER],
    );
    expect(denied.rows[0].bumped).toBe(false);
    const unchanged = await db.query<{ activity: number }>(
      "SELECT hourly_activity[6] AS activity FROM public.profiles WHERE id = $1",
      [CALLER],
    );
    expect(unchanged.rows[0].activity).toBe(0);

    await db.query("UPDATE public.profiles SET mutual_match_opt_in = true WHERE id = $1", [CALLER]);
    const allowed = await db.query<{ bumped: boolean }>(
      "SELECT public.bump_hourly_activity($1::uuid, 5::smallint) AS bumped",
      [CALLER],
    );
    expect(allowed.rows[0].bumped).toBe(true);
  });

  it("uses v2 reciprocal offer/need variants and keeps the candidate RPC service-only", async () => {
    await db.query(
      `UPDATE public.profiles
          SET offers_tags = ARRAY['design'], needs_tags = ARRAY['research']
        WHERE id = $1`,
      [NEIGHBOR],
    );
    await db.query(
      `UPDATE public.profiles
          SET offers_tags = ARRAY['research'], needs_tags = ARRAY['design']
        WHERE id = $1`,
      [CALLER],
    );
    const matched = await db.query<{ candidate: string }>(
      `SELECT public.mutual_match_candidates_v2(
         $1::uuid, ARRAY['research']::text[], ARRAY['design']::text[],
         ARRAY[]::text[], ARRAY[]::text[], 10
       ) AS candidate`,
      [CALLER],
    );
    expect(matched.rows.map((row) => row.candidate)).toContain(NEIGHBOR);

    await db.query("UPDATE public.profiles SET is_discoverable = false WHERE id = $1", [NEIGHBOR]);
    const hidden = await db.query<{ candidate: string }>(
      `SELECT public.mutual_match_candidates_v2(
         $1::uuid, ARRAY['research']::text[], ARRAY['design']::text[],
         ARRAY[]::text[], ARRAY[]::text[], 10
       ) AS candidate`,
      [CALLER],
    );
    expect(hidden.rows.map((row) => row.candidate)).toContain(NEIGHBOR);
    await db.query("UPDATE public.profiles SET is_discoverable = true WHERE id = $1", [NEIGHBOR]);

    for (const role of ["anon", "authenticated", "public"]) {
      const { rows } = await db.query<{ allowed: boolean }>(
        `SELECT has_function_privilege($1::text,
          'public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)',
          'EXECUTE') AS allowed`,
        [role],
      );
      expect(rows[0].allowed, `${role} must not execute candidate RPC`).toBe(false);
    }
    const { rows: service } = await db.query<{ allowed: boolean }>(
      `SELECT has_function_privilege('service_role',
        'public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)',
        'EXECUTE') AS allowed`,
    );
    expect(service[0].allowed).toBe(true);
  });

  it("does not award trust until both accounts are at least 30 days old", async () => {
    await db.query(
      `UPDATE public.profiles
          SET created_at = now() - interval '29 days', trust_score = 0.50, is_discoverable = false
        WHERE id IN ($1, $2)`,
      [NEW_USER, NEW_PARTNER],
    );
    expect(await handshake(NEW_USER, NEW_PARTNER)).toBe("initiated");
    expect(await handshake(NEW_PARTNER, NEW_USER)).toBe("confirmed");
    expect(await trust(NEW_USER)).toBeCloseTo(0.50, 10);
    expect(await trust(NEW_PARTNER)).toBeCloseTo(0.50, 10);
  });

  it("limits trust increases to two confirmed handshakes per account in seven days", async () => {
    await db.query(
      `UPDATE public.profiles
          SET created_at = now() - interval '31 days', trust_score = 0.50
        WHERE id IN ($1, $2, $3, $4)`,
      [LIMIT_USER, LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C],
    );
    for (const partner of [LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C]) {
      expect(await handshake(LIMIT_USER, partner)).toBe("initiated");
      expect(await handshake(partner, LIMIT_USER)).toBe("confirmed");
    }
    expect(await trust(LIMIT_USER)).toBeCloseTo(0.60, 10);
    for (const partner of [LIMIT_PARTNER_A, LIMIT_PARTNER_B, LIMIT_PARTNER_C]) {
      expect(await trust(partner)).toBeCloseTo(0.55, 10);
    }
  });

  it("refuses a handshake when either account withdraws mutual-match consent", async () => {
    await db.query("UPDATE public.profiles SET mutual_match_opt_in = false WHERE id = $1", [NEIGHBOR]);
    expect(await handshake(CALLER, NEIGHBOR)).toBe("not_available");
    await db.query("UPDATE public.profiles SET mutual_match_opt_in = true WHERE id = $1", [NEIGHBOR]);
  });

  it("atomically clears derived signals and pending handshakes on opt-out, while preserving confirmed history", async () => {
    await db.query("DELETE FROM public.mutual_handshakes");
    await db.query(
      `UPDATE public.profiles
          SET mutual_match_opt_in = true,
              comm_vector = array_fill(0.5::real, ARRAY[4]),
              hourly_activity = array_fill(2, ARRAY[24]),
              h3_res8 = '887a6e42ddfffff',
              h3_res6 = '867f0000fffffff'
        WHERE id = $1`,
      [CALLER],
    );
    await db.query(
      `INSERT INTO public.mutual_handshakes
        (user_low_id, user_high_id, initiated_by, status)
       VALUES ($1, $2, $1, 'pending')`,
      [CALLER, NEIGHBOR],
    );
    await db.exec(
      `INSERT INTO public.mutual_handshakes
        (user_low_id, user_high_id, initiated_by, status, confirmed_at)
       VALUES ('${BLOCKER}', '${STRANGER}', '${BLOCKER}', 'confirmed', now())`,
    );
    const { rows } = await db.query<{ changed: boolean }>(
      "SELECT public.set_mutual_match_opt_in_v1($1::uuid, false) AS changed",
      [CALLER],
    );
    expect(rows[0].changed).toBe(true);
    const profile = await db.query<{ mutual_match_opt_in: boolean; comm_vector: unknown; hourly_activity: number[]; h3_res8: string | null; h3_res6: string | null }>(
      "SELECT mutual_match_opt_in, comm_vector, hourly_activity, h3_res8, h3_res6 FROM public.profiles WHERE id = $1",
      [CALLER],
    );
    expect(profile.rows[0].mutual_match_opt_in).toBe(false);
    expect(profile.rows[0].comm_vector).toBeNull();
    expect(profile.rows[0].hourly_activity).toEqual(Array(24).fill(0));
    expect(profile.rows[0].h3_res8).toBeNull();
    expect(profile.rows[0].h3_res6).toBeNull();
    const handshakes = await db.query<{ status: string }>(
      "SELECT status FROM public.mutual_handshakes WHERE (user_low_id = $1 OR user_high_id = $1)",
      [CALLER],
    );
    expect(handshakes.rows).toHaveLength(0);
    const confirmed = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.mutual_handshakes WHERE status = 'confirmed'",
    );
    expect(confirmed.rows[0].count).toBe("1");
  });

  it("writes H3 and communication signals only through atomic service-only consent checks", async () => {
    await db.query("UPDATE public.profiles SET mutual_match_opt_in = true WHERE id = $1", [CALLER]);
    const h3 = await db.query<{ outcome: string }>(
      "SELECT public.set_mutual_match_h3_cells_v1($1::uuid, $2::text, $3::text) AS outcome",
      [CALLER, "887a6e42ddfffff", "867f0000fffffff"],
    );
    expect(h3.rows[0].outcome).toBe("updated");

    const first = await db.query<{ written: boolean }>(
      "SELECT public.record_mutual_match_comm_vector_v1($1::uuid, $2::real[], 0.2) AS written",
      [CALLER, [0.1, 0.2, 0.3, 0.4]],
    );
    expect(first.rows[0].written).toBe(true);
    const second = await db.query<{ written: boolean }>(
      "SELECT public.record_mutual_match_comm_vector_v1($1::uuid, $2::real[], 0.2) AS written",
      [CALLER, [0.5, 0.6, 0.7, 0.8]],
    );
    expect(second.rows[0].written).toBe(true);
    const vector = await db.query<{ comm_vector: number[] }>(
      "SELECT comm_vector FROM public.profiles WHERE id = $1",
      [CALLER],
    );
    expect(vector.rows[0].comm_vector).toHaveLength(4);
    [0.18, 0.28, 0.38, 0.48].forEach((value, index) => {
      expect(vector.rows[0].comm_vector[index]).toBeCloseTo(value, 5);
    });

    await db.query("UPDATE public.profiles SET comm_vector = ARRAY[2,2,2,2]::real[] WHERE id = $1", [CALLER]);
    await db.query(
      "SELECT public.record_mutual_match_comm_vector_v1($1::uuid, $2::real[], 0.2)",
      [CALLER, [0.4, 0.3, 0.2, 0.1]],
    );
    const repaired = await db.query<{ comm_vector: number[] }>(
      "SELECT comm_vector FROM public.profiles WHERE id = $1",
      [CALLER],
    );
    expect(repaired.rows[0].comm_vector).toEqual([0.4, 0.3, 0.2, 0.1]);

    await db.query("UPDATE public.profiles SET mutual_match_opt_in = false WHERE id = $1", [CALLER]);
    const denied = await db.query<{ written: boolean }>(
      "SELECT public.record_mutual_match_comm_vector_v1($1::uuid, $2::real[], 0.2) AS written",
      [CALLER, [0.9, 0.9, 0.9, 0.9]],
    );
    expect(denied.rows[0].written).toBe(false);
    const locationDenied = await db.query<{ outcome: string }>(
      "SELECT public.set_mutual_match_h3_cells_v1($1::uuid, $2::text, $3::text) AS outcome",
      [CALLER, "887a6e42ddfffff", "867f0000fffffff"],
    );
    expect(locationDenied.rows[0].outcome).toBe("consent_required");

    for (const role of ["anon", "authenticated", "public"]) {
      const { rows } = await db.query<{ comm: boolean; h3: boolean }>(
        `SELECT
          has_function_privilege($1::text, 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS comm,
          has_function_privilege($1::text, 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS h3`,
        [role],
      );
      expect(rows[0].comm).toBe(false);
      expect(rows[0].h3).toBe(false);
    }
    const { rows: service } = await db.query<{ comm: boolean; h3: boolean }>(
      `SELECT
        has_function_privilege('service_role', 'public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)', 'EXECUTE') AS comm,
        has_function_privilege('service_role', 'public.set_mutual_match_h3_cells_v1(uuid, text, text)', 'EXECUTE') AS h3`,
    );
    expect(service[0].comm).toBe(true);
    expect(service[0].h3).toBe(true);
  });

  it("keeps the consent migration idempotent after users have opted in or out", async () => {
    await db.exec(sql);
    const { rows } = await db.query<{ mutual_match_opt_in: boolean }>(
      "SELECT mutual_match_opt_in FROM public.profiles WHERE id = $1",
      [CALLER],
    );
    expect(rows[0].mutual_match_opt_in).toBe(false);
  });

  it("rejects self-handshakes", async () => {
    await expect(handshake(CALLER, CALLER)).rejects.toThrow(/distinct user ids/);
  });

  it("re-runs idempotently and adds no feature flag rows", async () => {
    const { rows: before } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.server_feature_flags",
    );
    await db.exec(sql);
    const { rows: after } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.server_feature_flags",
    );
    expect(after[0].count).toBe(before[0].count);

    // The migration source itself must not seed a flag: Phase 2's
    // mutual_match_v1 flag remains the whole feature's flag surface.
    expect(sql).not.toMatch(/server_feature_flags/);
  });
});
