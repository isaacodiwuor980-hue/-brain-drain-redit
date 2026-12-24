import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Replays proposal 0034 on a disposable database.
 *
 * The properties under test are the ones that make "verified" mean something:
 * single use, expiry, a guess limit, newest-code-wins, and one number per owner.
 * Digests are supplied directly — the route test owns the hashing contract.
 */

const ALICE = "00000000-0000-4000-8000-00000000000a";
const BOB = "00000000-0000-4000-8000-00000000000b";

const PHONE_A = "a".repeat(64);
const PHONE_B = "b".repeat(64);
const CODE_GOOD = "c".repeat(64);
const CODE_BAD = "d".repeat(64);

let db: PGlite;

async function start(owner: string, phoneHash: string, codeHash: string, ttl = 600) {
  const { rows } = await db.query<{ result: { request_id: string } }>(
    "SELECT public.start_phone_verification_v1($1, $2, $3, $4) AS result",
    [owner, phoneHash, codeHash, ttl],
  );
  return rows[0].result;
}

async function confirm(owner: string, phoneHash: string, codeHash: string) {
  const { rows } = await db.query<{
    result: { status: string; attempts_left?: number };
  }>("SELECT public.confirm_phone_verification_v1($1, $2, $3) AS result", [
    owner,
    phoneHash,
    codeHash,
  ]);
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
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    INSERT INTO auth.users(id) VALUES ('${ALICE}'), ('${BOB}');
  `);
  await db.exec(await readFile("supabase/proposals/0034_phone_verification_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec(
    "DELETE FROM public.phone_verification_requests_v1; DELETE FROM public.verified_phones_v1;",
  );
});

describe("phone verification (proposal replay)", () => {
  it("verifies the matching code and records the number once", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    expect(await confirm(ALICE, PHONE_A, CODE_GOOD)).toMatchObject({ status: "verified" });

    const rows = await db.query<{ owner_id: string; phone_hash: string }>(
      "SELECT owner_id, phone_hash FROM public.verified_phones_v1",
    );
    expect(rows.rows).toEqual([{ owner_id: ALICE, phone_hash: PHONE_A }]);
  });

  it("consumes the code, so a replay cannot verify twice", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    await confirm(ALICE, PHONE_A, CODE_GOOD);
    expect(await confirm(ALICE, PHONE_A, CODE_GOOD)).toEqual({ status: "expired" });
  });

  it("counts wrong guesses and locks after the limit", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    // Tighten the limit for this request only, so the test does not depend on the default.
    await db.exec("UPDATE public.phone_verification_requests_v1 SET max_attempts = 2");

    expect(await confirm(ALICE, PHONE_A, CODE_BAD)).toEqual({
      status: "mismatch",
      attempts_left: 1,
    });
    expect(await confirm(ALICE, PHONE_A, CODE_BAD)).toEqual({ status: "locked", attempts_left: 0 });
    // The right code cannot rescue a locked request.
    expect(await confirm(ALICE, PHONE_A, CODE_GOOD)).toEqual({
      status: "locked",
      attempts_left: 0,
    });
    const verified = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.verified_phones_v1",
    );
    expect(verified.rows[0].count).toBe(0);
  });

  it("refuses an expired code", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    await db.exec(
      "UPDATE public.phone_verification_requests_v1 SET expires_at = now() - interval '1 second'",
    );
    expect(await confirm(ALICE, PHONE_A, CODE_GOOD)).toEqual({ status: "expired" });
  });

  it("only accepts the newest outstanding code", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    const secondCode = "e".repeat(64);
    await start(ALICE, PHONE_A, secondCode);

    // The superseded code is no longer the one under test: it counts as a wrong guess.
    expect(await confirm(ALICE, PHONE_A, CODE_GOOD)).toMatchObject({ status: "mismatch" });
    expect(await confirm(ALICE, PHONE_A, secondCode)).toMatchObject({ status: "verified" });
  });

  it("keeps owners apart: another owner's code never verifies this one", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    expect(await confirm(BOB, PHONE_A, CODE_GOOD)).toEqual({ status: "expired" });
    expect(await confirm(ALICE, PHONE_A, CODE_GOOD)).toMatchObject({ status: "verified" });
  });

  it("replaces the number on re-verification instead of adding a second row", async () => {
    await start(ALICE, PHONE_A, CODE_GOOD);
    await confirm(ALICE, PHONE_A, CODE_GOOD);
    await start(ALICE, PHONE_B, CODE_GOOD);
    await confirm(ALICE, PHONE_B, CODE_GOOD);

    const rows = await db.query<{ phone_hash: string }>(
      "SELECT phone_hash FROM public.verified_phones_v1 WHERE owner_id = $1",
      [ALICE],
    );
    expect(rows.rows).toEqual([{ phone_hash: PHONE_B }]);
  });

  it("rejects unknown owners, bad digests and out-of-range TTLs", async () => {
    expect(await failureOf(start("00000000-0000-4000-8000-0000000000ff", PHONE_A, CODE_GOOD))).toBe(
      "42501",
    );
    expect(await failureOf(start(ALICE, "not-a-digest", CODE_GOOD))).toBe("22023");
    expect(await failureOf(start(ALICE, PHONE_A, "xyz"))).toBe("22023");
    expect(await failureOf(start(ALICE, PHONE_A, CODE_GOOD, 10))).toBe("22023");
    expect(
      await failureOf(confirm("00000000-0000-4000-8000-0000000000ff", PHONE_A, CODE_GOOD)),
    ).toBe("42501");
  });

  it("stores no plaintext and is unreachable from client roles", async () => {
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name IN ('phone_verification_requests_v1', 'verified_phones_v1')`,
    );
    const names = columns.rows.map((row) => row.column_name);
    expect(names).not.toContain("phone");
    expect(names).not.toContain("code");

    const privileges = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_name IN ('start_phone_verification_v1', 'confirm_phone_verification_v1')`,
    );
    const grantees = privileges.rows.map((row) => row.grantee);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(grantees).not.toContain(role);
    }
  });
});
