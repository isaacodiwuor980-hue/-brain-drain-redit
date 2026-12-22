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
const CALLER = "00000000-0000-4000-8000-000000000001";
const NEIGHBOR = "00000000-0000-4000-8000-000000000002";
const BLOCKER = "00000000-0000-4000-8000-000000000003";
const STRANGER = "00000000-0000-4000-8000-000000000004";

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
      ('00000000-0000-4000-8000-000000000004');
    INSERT INTO public.profiles(id, username) VALUES
      ('00000000-0000-4000-8000-000000000001', 'caller'),
      ('00000000-0000-4000-8000-000000000002', 'neighbor'),
      ('00000000-0000-4000-8000-000000000003', 'blocker'),
      ('00000000-0000-4000-8000-000000000004', 'stranger');
  `);
  await db.exec(await readFile(SIGNALS_MIGRATION, "utf8"));
  sql = await readFile(MIGRATION, "utf8");
  await db.exec(sql);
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
