import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Production apply rehearsal for the three mutual-match migrations, in
 * their exact order, from a pristine fixture: profile fields (120000) →
 * signals (130000) → handshakes (140000). After each step the schema is
 * checked so a dependency gap surfaces at the step that introduced it, and
 * the final step proves a working bilateral handshake end-to-end (initiate
 * → confirm → trust bump) before the whole trio is re-applied for
 * idempotency. This is the disposable-database half of the rollout; the
 * real primary/staging window stays with the owner (AGENTS.md §2).
 */

const MIGRATIONS = [
  "supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql",
  "supabase/migrations/20261218130000_mutual_match_signals_v1.sql",
  "supabase/migrations/20261218140000_mutual_match_handshakes_v1.sql",
  "supabase/migrations/20261218150000_mutual_match_explicit_opt_in_v1.sql",
];
const CALLER = "00000000-0000-4000-8000-000000000001";
const NEIGHBOR = "00000000-0000-4000-8000-000000000002";

let db: PGlite;
const sql: string[] = [];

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
      created_at timestamptz NOT NULL DEFAULT now()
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
      ('00000000-0000-4000-8000-000000000002');
    INSERT INTO public.profiles(id, username) VALUES
      ('00000000-0000-4000-8000-000000000001', 'caller'),
      ('00000000-0000-4000-8000-000000000002', 'neighbor');
  `);
  for (const path of MIGRATIONS) sql.push(await readFile(path, "utf8"));
}, 30000);

afterAll(async () => {
  await db.close();
});

async function columns(table: string): Promise<string[]> {
  const { rows } = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((row) => row.column_name);
}

async function functionNames(): Promise<string[]> {
  const { rows } = await db.query<{ proname: string }>(
    `SELECT proname FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace ORDER BY proname`,
  );
  return rows.map((row) => row.proname);
}

async function flagCount(): Promise<number> {
  const { rows } = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM public.server_feature_flags",
  );
  return Number(rows[0].count);
}

describe("mutual-match migration sequence (production apply rehearsal)", () => {
  it("step 1 — profile fields apply cleanly to a minimal profiles table", async () => {
    await db.exec(sql[0]);
    expect(await columns("profiles")).toEqual([
      "id",
      "username",
      "bio",
      "is_discoverable",
      "created_at",
      "offers_tags",
      "needs_tags",
      "accessibility_tags",
    ]);
    const { rows: indexes } = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'profiles'
        ORDER BY indexname`,
    );
    expect(indexes.map((row) => row.indexname)).toEqual(expect.arrayContaining([
      "profiles_offers_tags_gin_idx",
      "profiles_needs_tags_gin_idx",
      "profiles_accessibility_tags_gin_idx",
    ]));
    // Signals must NOT exist yet — proves the steps are genuinely ordered.
    expect(await functionNames()).not.toContain("mutual_match_candidates_v1");
  });

  it("step 2 — signals apply on top: five columns, both RPCs, one flag", async () => {
    await db.exec(sql[1]);
    const profileColumns = await columns("profiles");
    for (const column of ["comm_vector", "hourly_activity", "h3_res8", "h3_res6", "trust_score"]) {
      expect(profileColumns, `step 2 must add ${column}`).toContain(column);
    }
    expect(await functionNames()).toEqual(expect.arrayContaining([
      "bump_hourly_activity",
      "mutual_match_candidates_v1",
    ]));
    expect(await flagCount()).toBe(1);
    const { rows: flags } = await db.query<{ name: string; enabled: boolean }>(
      "SELECT name, enabled FROM public.server_feature_flags",
    );
    expect(flags).toEqual([{ name: "mutual_match_v1", enabled: false }]);
    expect(await columns("mutual_handshakes")).toEqual([]);
  });

  it("step 3 — handshakes apply last without adding flags or dropping anything", async () => {
    await db.exec(sql[2]);
    expect(await columns("mutual_handshakes")).toEqual([
      "user_low_id",
      "user_high_id",
      "initiated_by",
      "status",
      "created_at",
      "confirmed_at",
    ]);
    expect(await functionNames()).toContain("mutual_handshake_v1");
    expect(await flagCount()).toBe(1);
    // Earlier steps survived intact.
    const profileColumns = await columns("profiles");
    for (const column of ["offers_tags", "trust_score", "h3_res8"]) {
      expect(profileColumns).toContain(column);
    }
  });

  it("step 4 — explicit opt-in consent column + RPC apply and default off", async () => {
    await db.exec(sql[3]);
    expect(await columns("profiles")).toContain("mutual_match_opt_in");
    expect(await functionNames()).toContain("set_mutual_match_opt_in_v1");
    const preConsent = await db.query<{ result: string }>(
      "SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS result",
      [CALLER, NEIGHBOR],
    );
    expect(preConsent.rows[0].result).toBe("not_available");
  });

  it("step 5 — a bilateral handshake works end-to-end once both accounts opt in", async () => {
    await db.query("SELECT public.set_mutual_match_opt_in_v1($1::uuid, true)", [CALLER]);
    await db.query("SELECT public.set_mutual_match_opt_in_v1($1::uuid, true)", [NEIGHBOR]);
    const initiate = await db.query<{ result: string }>(
      "SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS result",
      [CALLER, NEIGHBOR],
    );
    expect(initiate.rows[0].result).toBe("initiated");
    const confirm = await db.query<{ result: string }>(
      "SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS result",
      [NEIGHBOR, CALLER],
    );
    expect(confirm.rows[0].result).toBe("confirmed");
    const { rows } = await db.query<{ trust_score: string | number }>(
      "SELECT trust_score FROM public.profiles WHERE id = $1",
      [CALLER],
    );
    expect(Number(rows[0].trust_score)).toBeCloseTo(0.55, 10);
  });

  it("step 6 — all four migrations re-apply idempotently in order", async () => {
    for (const migration of sql) await db.exec(migration);
    expect(await flagCount()).toBe(1);
    expect(await functionNames()).toEqual(expect.arrayContaining([
      "bump_hourly_activity",
      "mutual_match_candidates_v1",
      "mutual_handshake_v1",
      "set_mutual_match_opt_in_v1",
    ]));
    const { rows: handshakes } = await db.query(
      "SELECT 1 FROM public.mutual_handshakes WHERE user_low_id = $1 AND user_high_id = $2",
      [CALLER, NEIGHBOR],
    );
    expect(handshakes).toHaveLength(1);
    const { rows: flags } = await db.query<{ enabled: boolean }>(
      "SELECT enabled FROM public.server_feature_flags WHERE name = 'mutual_match_v1'",
    );
    expect(flags[0].enabled).toBe(false); // re-apply must not flip the gate
  });
});
