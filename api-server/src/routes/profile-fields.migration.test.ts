import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Replays proposal 0035 on a disposable database.
 *
 * The claim being tested is the one the local-only setting could not make:
 * another account reading the same profile cannot see an `only_me` field, and
 * the read path decides that from the viewer's id — not from anything the
 * client sends.
 */

const OWEN = "00000000-0000-4000-8000-00000000000a";
const VERA = "00000000-0000-4000-8000-00000000000b";

let db: PGlite;

async function set(owner: string, field: string, audience: string) {
  const { rows } = await db.query<{ result: Record<string, unknown> }>(
    "SELECT public.set_profile_field_visibility_v1($1, $2, $3) AS result",
    [owner, field, audience],
  );
  return rows[0].result;
}

async function list(owner: string, viewer: string | null) {
  const { rows } = await db.query<{
    result: { is_owner: boolean; fields: Record<string, { audience: string }> };
  }>("SELECT public.list_profile_field_visibility_v1($1, $2) AS result", [owner, viewer]);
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
    INSERT INTO auth.users(id) VALUES ('${OWEN}'), ('${VERA}');
  `);
  await db.exec(await readFile("supabase/proposals/0035_profile_field_visibility_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec("DELETE FROM public.profile_field_visibility_v1;");
});

describe("profile field visibility (proposal replay)", () => {
  it("stores the choice and returns it to the owner", async () => {
    const saved = await set(OWEN, "location", "only_me");
    expect(saved).toMatchObject({ field: "location", audience: "only_me" });

    const mine = await list(OWEN, OWEN);
    expect(mine.is_owner).toBe(true);
    expect(mine.fields.location).toMatchObject({ audience: "only_me" });
  });

  it("hides an only_me field from another account", async () => {
    await set(OWEN, "location", "only_me");
    await set(OWEN, "work", "public");

    const theirs = await list(OWEN, VERA);
    expect(theirs.is_owner).toBe(false);
    expect(Object.keys(theirs.fields)).toEqual(["work"]);
    expect(theirs.fields).not.toHaveProperty("location");
  });

  it("shows nothing but public rows to an anonymous reader", async () => {
    await set(OWEN, "location", "only_me");
    await set(OWEN, "interests", "public");

    const anonView = await list(OWEN, null);
    expect(Object.keys(anonView.fields)).toEqual(["interests"]);
  });

  it("updates in place rather than duplicating the setting", async () => {
    await set(OWEN, "birthday", "only_me");
    await set(OWEN, "birthday", "public");

    const rows = await db.query<{ audience: string }>(
      "SELECT audience FROM public.profile_field_visibility_v1 WHERE owner_id = $1 AND field = 'birthday'",
      [OWEN],
    );
    expect(rows.rows).toEqual([{ audience: "public" }]);
  });

  it("keeps owners apart", async () => {
    await set(OWEN, "location", "only_me");
    await set(VERA, "location", "public");

    expect(Object.keys((await list(VERA, OWEN)).fields)).toEqual(["location"]);
    expect(Object.keys((await list(OWEN, VERA)).fields)).toEqual([]);
  });

  it("rejects unknown audiences, fields and accounts", async () => {
    // Unknown audience is rejected by the function; unknown field by the table check.
    expect(await failureOf(set(OWEN, "location", "friends"))).toBe("22023");
    expect(await failureOf(set(OWEN, "favourite_colour", "public"))).toBe("23514");
    expect(await failureOf(set("00000000-0000-4000-8000-0000000000ff", "location", "public"))).toBe(
      "42501",
    );
  });

  it("is unreachable from client roles", async () => {
    const privileges = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_name IN ('set_profile_field_visibility_v1', 'list_profile_field_visibility_v1')`,
    );
    const grantees = privileges.rows.map((row) => row.grantee);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(grantees).not.toContain(role);
    }

    const tables = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.table_privileges
       WHERE table_name = 'profile_field_visibility_v1'`,
    );
    const tableGrantees = tables.rows.map((row) => row.grantee);
    for (const role of ["anon", "authenticated"]) {
      expect(tableGrantees).not.toContain(role);
    }
  });
});
