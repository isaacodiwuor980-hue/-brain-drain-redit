import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Pins the mutual-match signals migration: additive columns with shape
 * constraints, partial H3 indexes, the default-off release flag, both
 * service-role-only RPCs (histogram bump + candidate pool), bilateral
 * block exclusion in the candidate prefilter, and idempotent re-runs.
 * Mirrors the profile-fields fixture prelude plus user_blocks (the
 * migration's hard dependency).
 */

const MIGRATION = "supabase/migrations/20261218130000_mutual_match_signals_v1.sql";
const CALLER = "00000000-0000-4000-8000-000000000001";
const NEIGHBOR = "00000000-0000-4000-8000-000000000002";
const BLOCKER = "00000000-0000-4000-8000-000000000003";
const STRANGER = "00000000-0000-4000-8000-000000000004";

let db: PGlite;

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
      ('00000000-0000-4000-8000-000000000004');
    INSERT INTO public.profiles(id, username) VALUES
      ('00000000-0000-4000-8000-000000000001', 'caller'),
      ('00000000-0000-4000-8000-000000000002', 'neighbor'),
      ('00000000-0000-4000-8000-000000000003', 'blocker'),
      ('00000000-0000-4000-8000-000000000004', 'stranger');
  `);
  await db.exec(await readFile(MIGRATION, "utf8"));
}, 30000);

afterAll(async () => {
  await db.close();
});

describe("mutual-match signals migration", () => {
  it("adds all five signal columns with safe defaults on existing rows", async () => {
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT comm_vector, hourly_activity, h3_res8, h3_res6, trust_score
         FROM public.profiles WHERE id = $1`,
      [CALLER],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.comm_vector).toBeNull();
    expect(row.hourly_activity).toHaveLength(24);
    expect((row.hourly_activity as number[]).every((v) => v === 0)).toBe(true);
    expect(row.h3_res8).toBeNull();
    expect(row.h3_res6).toBeNull();
    expect(Number(row.trust_score)).toBeCloseTo(0.5, 10);
  });

  it("enforces the shape and range CHECK constraints", async () => {
    await expect(
      db.query(
        `UPDATE public.profiles SET comm_vector = ARRAY[0.1,0.2,0.3]::real[] WHERE id = $1`,
        [CALLER],
      ),
    ).rejects.toThrow(/comm_vector_shape_check|comm_vector must contain/);
    await expect(
      db.query(
        `UPDATE public.profiles SET hourly_activity = ARRAY[1,2,3]::integer[] WHERE id = $1`,
        [CALLER],
      ),
    ).rejects.toThrow(/hourly_activity_shape_check|hourly_activity must contain/);
    await expect(
      db.query(`UPDATE public.profiles SET trust_score = 1.5 WHERE id = $1`, [CALLER]),
    ).rejects.toThrow(/trust_score_range_check|trust_score must be between/);
    await expect(
      db.query(`UPDATE public.profiles SET trust_score = -0.1 WHERE id = $1`, [CALLER]),
    ).rejects.toThrow(/trust_score_range_check|trust_score must be between/);
  });

  it("creates the partial H3 indexes", async () => {
    const { rows } = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE tablename = 'profiles'
          AND indexname IN ('profiles_h3_res8_idx', 'profiles_h3_res6_idx')`,
    );
    expect(rows.map((r) => r.indexname).sort()).toEqual([
      "profiles_h3_res6_idx",
      "profiles_h3_res8_idx",
    ]);
  });

  it("seeds mutual_match_v1 default-off and preserves existing values on re-run", async () => {
    const { rows } = await db.query<{ enabled: boolean }>(
      `SELECT enabled FROM public.server_feature_flags WHERE name = 'mutual_match_v1'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].enabled).toBe(false);

    // Owner flips it on; a migration re-run must NOT silently flip it back.
    await db.query(
      `UPDATE public.server_feature_flags SET enabled = true WHERE name = 'mutual_match_v1'`,
    );
    await db.exec(await readFile(MIGRATION, "utf8"));
    const { rows: after } = await db.query<{ enabled: boolean }>(
      `SELECT enabled FROM public.server_feature_flags WHERE name = 'mutual_match_v1'`,
    );
    expect(after[0].enabled).toBe(true);
    // Restore default-off for any later assertions.
    await db.query(
      `UPDATE public.server_feature_flags SET enabled = false WHERE name = 'mutual_match_v1'`,
    );
  });

  it("is idempotent — re-running the migration changes nothing", async () => {
    await db.exec(await readFile(MIGRATION, "utf8"));
    const { rows } = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles'
          AND column_name IN ('comm_vector','hourly_activity','h3_res8','h3_res6','trust_score')`,
    );
    expect(Number(rows[0].count)).toBe(5);
  });

  describe("bump_hourly_activity RPC", () => {
    it("increments the correct bucket (0-based hour → 1-based SQL index)", async () => {
      const { rows } = await db.query<{ bumped: boolean }>(
        `SELECT public.bump_hourly_activity($1::uuid, $2::smallint) AS bumped`,
        [CALLER, 7],
      );
      expect(rows[0].bumped).toBe(true);
      const { rows: hist } = await db.query<{ hourly_activity: number[] }>(
        `SELECT hourly_activity FROM public.profiles WHERE id = $1`,
        [CALLER],
      );
      // JS arrays are 0-based: hour 7 → SQL index 8 → JS index 7.
      expect(hist[0].hourly_activity[7]).toBe(1);
      expect(hist[0].hourly_activity.filter((v) => v > 0)).toHaveLength(1);
      expect(hist[0].hourly_activity.reduce((a, b) => a + b, 0)).toBe(1);
    });

    it("caps the bucket at 10000", async () => {
      await db.query(
        `UPDATE public.profiles SET hourly_activity[24] = 9999 WHERE id = $1`,
        [CALLER],
      );
      await db.query(`SELECT public.bump_hourly_activity($1::uuid, 23::smallint)`, [CALLER]);
      const { rows } = await db.query<{ hourly_activity: number[] }>(
        `SELECT hourly_activity FROM public.profiles WHERE id = $1`,
        [CALLER],
      );
      expect(rows[0].hourly_activity[23]).toBe(10_000);
    });

    it("returns false when the profile row is missing", async () => {
      const { rows } = await db.query<{ bumped: boolean }>(
        `SELECT public.bump_hourly_activity($1::uuid, 5::smallint) AS bumped`,
        ["00000000-0000-4000-8000-0000000000ff"],
      );
      expect(rows[0].bumped).toBe(false);
    });

    it("rejects hours outside 0..23", async () => {
      await expect(
        db.query(`SELECT public.bump_hourly_activity($1::uuid, 24::smallint)`, [CALLER]),
      ).rejects.toThrow(/hour in 0\.\.23/);
      await expect(
        db.query(`SELECT public.bump_hourly_activity($1::uuid, (-1)::smallint)`, [CALLER]),
      ).rejects.toThrow(/hour in 0\.\.23/);
    });

    it("is service-role only", async () => {
      const { rows } = await db.query<{ has: boolean }>(
        `SELECT has_function_privilege('anon', 'public.bump_hourly_activity(uuid, smallint)', 'EXECUTE') AS has`,
      );
      expect(rows[0].has).toBe(false);
      const { rows: auth } = await db.query<{ has: boolean }>(
        `SELECT has_function_privilege('authenticated', 'public.bump_hourly_activity(uuid, smallint)', 'EXECUTE') AS has`,
      );
      expect(auth[0].has).toBe(false);
      const { rows: svc } = await db.query<{ has: boolean }>(
        `SELECT has_function_privilege('service_role', 'public.bump_hourly_activity(uuid, smallint)', 'EXECUTE') AS has`,
      );
      expect(svc[0].has).toBe(true);
    });
  });

  describe("mutual_match_candidates_v1 RPC", () => {
    const RING6 = "867f0000fffffff"; // arbitrary valid-looking res-6 strings
    const RING8 = "887f00000000000";

    beforeAll(async () => {
      // neighbor: tag overlap with caller + in-ring; blocker: overlaps but
      // blocked in BOTH directions across the two rows below; stranger:
      // discoverable, no overlap, out of ring.
      await db.query(
        `UPDATE public.profiles
            SET offers_tags = ARRAY['calculus'], needs_tags = ARRAY['business'],
                h3_res6 = $2, h3_res8 = $3
          WHERE id = $1`,
        [CALLER, RING6, RING8],
      );
      await db.query(
        `UPDATE public.profiles
            SET offers_tags = ARRAY['business'], needs_tags = ARRAY['calculus'],
                h3_res6 = $2, h3_res8 = $3
          WHERE id = $1`,
        [NEIGHBOR, RING6, RING8],
      );
      await db.query(
        `UPDATE public.profiles
            SET offers_tags = ARRAY['business'], needs_tags = ARRAY['calculus']
          WHERE id = $1`,
        [BLOCKER],
      );
      await db.query(
        `INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1, $2)`,
        [CALLER, BLOCKER],
      );
    });

    it("returns overlap + ring candidates but excludes bilateral blocks", async () => {
      const { rows } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [RING6], [RING8], 100],
      );
      const ids = rows.map((r) => r.mutual_match_candidates_v1);
      expect(ids).toContain(NEIGHBOR);
      expect(ids).not.toContain(BLOCKER); // blocked by caller
      expect(ids).not.toContain(CALLER); // never self
      // stranger has no overlap and is out of ring → not a candidate here.
      expect(ids).not.toContain(STRANGER);
    });

    it("excludes candidates who blocked the caller (reverse direction)", async () => {
      await db.query(
        `INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1, $2)`,
        [STRANGER, CALLER],
      );
      // Genuine overlap: stranger offers what the caller needs (business).
      await db.query(
        `UPDATE public.profiles SET offers_tags = ARRAY['business'] WHERE id = $1`,
        [STRANGER],
      );
      const { rows } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [], [], 100],
      );
      const ids = rows.map((r) => r.mutual_match_candidates_v1);
      // Stranger now overlaps but blocked the caller → still excluded.
      expect(ids).not.toContain(STRANGER);
      await db.query(`DELETE FROM public.user_blocks WHERE blocker_id = $1`, [STRANGER]);
      await db.query(
        `UPDATE public.profiles SET offers_tags = '{}' WHERE id = $1`,
        [STRANGER],
      );
    });

    it("excludes non-discoverable accounts", async () => {
      await db.query(
        `UPDATE public.profiles SET is_discoverable = false WHERE id = $1`,
        [NEIGHBOR],
      );
      const { rows } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [RING6], [RING8], 100],
      );
      expect(rows.map((r) => r.mutual_match_candidates_v1)).not.toContain(NEIGHBOR);
      await db.query(
        `UPDATE public.profiles SET is_discoverable = true WHERE id = $1`,
        [NEIGHBOR],
      );
    });

    it("returns the full discoverable set when the caller has no signals", async () => {
      await db.query(
        `UPDATE public.profiles
            SET offers_tags = '{}', needs_tags = '{}', h3_res6 = NULL, h3_res8 = NULL
          WHERE id = $1`,
        [CALLER],
      );
      const { rows } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [], [], 100],
      );
      const ids = rows.map((r) => r.mutual_match_candidates_v1);
      expect(ids).toContain(NEIGHBOR);
      expect(ids).toContain(STRANGER);
      // Block exclusion is unconditional — the no-signals fallback never
      // resurrects a blocked account.
      expect(ids).not.toContain(BLOCKER);
      expect(ids).not.toContain(CALLER);
      // restore caller signals
      await db.query(
        `UPDATE public.profiles
            SET offers_tags = ARRAY['calculus'], needs_tags = ARRAY['business'],
                h3_res6 = $2, h3_res8 = $3
          WHERE id = $1`,
        [CALLER, RING6, RING8],
      );
    });

    it("clamps the limit to 1..500 and orders deterministically", async () => {
      const { rows: zero } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [], [], 0],
      );
      expect(zero.length).toBeLessThanOrEqual(1); // GREATEST(0,1) → 1
      const { rows: huge } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [], [], 10_000],
      );
      expect(huge.length).toBeLessThanOrEqual(500);

      const { rows: ordered } = await db.query<{ mutual_match_candidates_v1: string }>(
        `SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
        [CALLER, [], [], 100],
      );
      const { rows: meta } = await db.query<{ id: string; created_at: string }>(
        `SELECT id, created_at::text AS created_at FROM public.profiles
          WHERE id = ANY($1::uuid[]) ORDER BY created_at DESC, id ASC`,
        [ordered.map((r) => r.mutual_match_candidates_v1)],
      );
      expect(ordered.map((r) => r.mutual_match_candidates_v1)).toEqual(
        meta.map((r) => r.id),
      );
    });

    it("is service-role only", async () => {
      const { rows } = await db.query<{ has: boolean }>(
        `SELECT has_function_privilege('anon', 'public.mutual_match_candidates_v1(uuid, text[], text[], integer)', 'EXECUTE') AS has`,
      );
      expect(rows[0].has).toBe(false);
      const { rows: auth } = await db.query<{ has: boolean }>(
        `SELECT has_function_privilege('authenticated', 'public.mutual_match_candidates_v1(uuid, text[], text[], integer)', 'EXECUTE') AS has`,
      );
      expect(auth[0].has).toBe(false);
      const { rows: svc } = await db.query<{ has: boolean }>(
        `SELECT has_function_privilege('service_role', 'public.mutual_match_candidates_v1(uuid, text[], text[], integer)', 'EXECUTE') AS has`,
      );
      expect(svc[0].has).toBe(true);
    });

    it("raises for a missing caller id", async () => {
      await expect(
        db.query(`SELECT public.mutual_match_candidates_v1($1::uuid, $2::text[], $3::text[], $4::integer)`,
          [null, [], [], 10]),
      ).rejects.toThrow(/requires a user id/);
    });
  });
});
