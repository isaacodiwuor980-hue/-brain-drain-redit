import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Replays proposal 0033 (XP ledger + leaderboard) on a disposable database.
 *
 * The properties that matter are the ones a fabricated leaderboard cannot have:
 * amounts come from the server's table, a repeated idempotency key never pays
 * twice, the ranking is a query over the ledger, and a tampered caller cannot
 * influence either the amount or the order.
 */

const ALICE = "00000000-0000-4000-8000-00000000000a";
const BOB = "00000000-0000-4000-8000-00000000000b";
const CAROL = "00000000-0000-4000-8000-00000000000c";

let db: PGlite;

async function award(owner: string, action: string, key: string) {
  const { rows } = await db.query<{ result: Record<string, unknown> }>(
    "SELECT public.award_xp_v1($1, $2, $3) AS result",
    [owner, action, key],
  );
  return rows[0].result;
}

async function leaderboard(window = "weekly", limit = 20) {
  const { rows } = await db.query<{
    result: { window: string; entries: Array<{ owner_id: string; score: number; rank: number }> };
  }>("SELECT public.leaderboard_v1($1, $2) AS result", [window, limit]);
  return rows[0].result;
}

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return String((error as { code?: string }).code ?? (error as Error).message);
  }
  throw new Error("expected the call to fail");
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, deleted_at timestamptz, banned_until timestamptz);
    INSERT INTO auth.users(id) VALUES ('${ALICE}'), ('${BOB}'), ('${CAROL}');
  `);
  await db.exec(await readFile("supabase/proposals/0033_xp_ledger_and_leaderboard_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("xp ledger (proposal replay)", () => {
  it("awards the server-side amount for the action, never a caller-supplied one", async () => {
    const first = await award(ALICE, "post_created", "post-a-1");
    expect(first).toMatchObject({ action: "post_created", amount: 10, replayed: false });

    const answer = await award(ALICE, "answer_given", "answer-a-1");
    expect(answer).toMatchObject({ amount: 15, total: 25 });
  });

  it("cannot double-award the same idempotency key", async () => {
    const replay = await award(ALICE, "post_created", "post-a-1");
    expect(replay).toMatchObject({ amount: 10, total: 25, replayed: true });

    const count = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.xp_ledger_v1 WHERE owner_id = $1",
      [ALICE],
    );
    expect(count.rows[0].count).toBe(2);
  });

  it("rejects unknown actions, malformed keys and inactive accounts", async () => {
    expect(await failureOf(award(ALICE, "nonsense_action", "key-abcdefgh"))).toBe("22023");
    expect(await failureOf(award(ALICE, "post_created", "short"))).toBe("22023");
    expect(
      await failureOf(
        award("00000000-0000-4000-8000-0000000000ff", "post_created", "key-abcdefgh"),
      ),
    ).toBe("42501");
  });

  it("ranks by summed ledger amounts, with a stable tie-break", async () => {
    await award(BOB, "brain_created", "brain-b-1"); // 25
    await award(CAROL, "post_created", "post-c-1"); // 10
    await award(CAROL, "practice_scenario_completed", "scenario-c-1"); // 20

    const weekly = await leaderboard("weekly");
    // Carol 30, then Alice and Bob on 25: the tie breaks on who reached it first.
    expect(weekly.entries.map((entry) => entry.owner_id)).toEqual([CAROL, ALICE, BOB]);
    expect(weekly.entries.map((entry) => entry.score)).toEqual([30, 25, 25]);
    expect(weekly.entries.map((entry) => entry.rank)).toEqual([1, 2, 3]);
  });

  it("applies the requested limit", async () => {
    const top = await leaderboard("weekly", 1);
    expect(top.entries).toHaveLength(1);
    expect(top.entries[0].owner_id).toBe(CAROL);
  });

  it("uses the window it advertises", async () => {
    const daily = await leaderboard("daily");
    expect(daily.window).toBe("daily");
    // Everything awarded in this test run is inside today's window.
    expect(daily.entries.length).toBeGreaterThan(0);

    // Backdate every award beyond the weekly window and confirm it drops out.
    await db.exec("UPDATE public.xp_ledger_v1 SET created_at = now() - interval '30 days'");
    expect((await leaderboard("weekly")).entries).toEqual([]);
    expect((await leaderboard("all_time")).entries.length).toBe(3);
  });

  it("rejects an unknown window", async () => {
    expect(await failureOf(leaderboard("monthly"))).toBe("22023");
  });

  it("is unreachable from client roles", async () => {
    const privileges = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_name IN ('award_xp_v1', 'leaderboard_v1')`,
    );
    const grantees = privileges.rows.map((row) => row.grantee);
    expect(grantees).not.toContain("anon");
    expect(grantees).not.toContain("authenticated");
    expect(grantees).not.toContain("service_role");
  });
});
