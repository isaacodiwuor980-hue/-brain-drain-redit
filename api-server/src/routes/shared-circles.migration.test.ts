import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Replays proposal 0037 (shared Circles, items G and H) on a disposable database.
 *
 * The gate stays shut, so nothing here touches a real deployment. What the test
 * pins down is the authority model the gate is protecting: one owner, requests
 * that a moderator decides, roles only the owner can change, and charter or
 * settings edits restricted to owners and moderators.
 */

const OWNER = "00000000-0000-4000-8000-00000000000a";
const MOD = "00000000-0000-4000-8000-00000000000b";
const JOINER = "00000000-0000-4000-8000-00000000000c";
const STRANGER = "00000000-0000-4000-8000-00000000000d";

const CIRCLE = "circle-nairobi-builders";

let db: PGlite;

async function call<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await db.query<{ result: T }>(`SELECT ${sql} AS result`, params);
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
    INSERT INTO auth.users(id) VALUES ('${OWNER}'), ('${MOD}'), ('${JOINER}'), ('${STRANGER}');
  `);
  await db.exec(await readFile("supabase/proposals/0037_shared_circle_membership_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec(`
    DELETE FROM public.circle_members_v1;
    DELETE FROM public.circle_charters_v1;
    DELETE FROM public.circle_settings_v1;
  `);
  await call("public.create_shared_circle_v1($1, $2, $3)", [
    CIRCLE,
    OWNER,
    "Build things in Nairobi.",
  ]);
});

describe("shared Circles (proposal replay)", () => {
  it("creates one owner with a charter and default settings", async () => {
    const overview = await call<{ viewer_role: string; charter: string; members: unknown[] }>(
      "public.circle_overview_v1($1, $2)",
      [CIRCLE, OWNER],
    );
    expect(overview.viewer_role).toBe("owner");
    expect(overview.charter).toBe("Build things in Nairobi.");
    expect(overview.members).toEqual([{ owner_id: OWNER, role: "owner" }]);

    const settings = await db.query<{ join_policy: string; post_policy: string }>(
      "SELECT join_policy, post_policy FROM public.circle_settings_v1 WHERE circle_id = $1",
      [CIRCLE],
    );
    expect(settings.rows[0]).toEqual({ join_policy: "request", post_policy: "members" });
  });

  it("refuses a second owner for the same Circle", async () => {
    expect(
      await failureOf(
        call("public.create_shared_circle_v1($1, $2, $3)", [CIRCLE, STRANGER, "Mine now"]),
      ),
    ).toBe("23505");
  });

  it("turns a join into a pending request that a moderator approves", async () => {
    expect(await call("public.request_circle_join_v1($1, $2)", [CIRCLE, JOINER])).toMatchObject({
      status: "pending",
      unchanged: false,
    });

    // Not a member yet: the overview still shows the owner only.
    const before = await call<{ viewer_role: string; members: unknown[] }>(
      "public.circle_overview_v1($1, $2)",
      [CIRCLE, JOINER],
    );
    expect(before.viewer_role).toBe("none");
    expect(before.members).toHaveLength(1);

    // A non-modifier cannot approve anyone.
    expect(
      await failureOf(
        call("public.decide_circle_join_v1($1, $2, $3, $4)", [CIRCLE, JOINER, JOINER, true]),
      ),
    ).toBe("42501");

    // Promote a second member to moderator, then let that moderator decide.
    await call("public.request_circle_join_v1($1, $2)", [CIRCLE, MOD]);
    await call("public.decide_circle_join_v1($1, $2, $3, $4)", [CIRCLE, OWNER, MOD, true]);
    await call("public.set_circle_role_v1($1, $2, $3, $4)", [CIRCLE, OWNER, MOD, "moderator"]);
    expect(
      await call("public.decide_circle_join_v1($1, $2, $3, $4)", [CIRCLE, MOD, JOINER, true]),
    ).toMatchObject({ status: "active", role: "member" });

    const after = await call<{ viewer_role: string; members: unknown[] }>(
      "public.circle_overview_v1($1, $2)",
      [CIRCLE, JOINER],
    );
    expect(after.viewer_role).toBe("member");
    expect(after.members).toHaveLength(3);
  });

  it("keeps a repeated request idempotent and rejects a request from a removed member", async () => {
    await call("public.request_circle_join_v1($1, $2)", [CIRCLE, JOINER]);
    expect(await call("public.request_circle_join_v1($1, $2)", [CIRCLE, JOINER])).toMatchObject({
      status: "pending",
      unchanged: true,
    });

    await db.exec(
      `UPDATE public.circle_members_v1 SET status = 'removed' WHERE owner_id = '${JOINER}'`,
    );
    expect(await failureOf(call("public.request_circle_join_v1($1, $2)", [CIRCLE, JOINER]))).toBe(
      "42501",
    );
  });

  it("lets only the owner change roles, and never their own", async () => {
    await call("public.request_circle_join_v1($1, $2)", [CIRCLE, JOINER]);
    await call("public.decide_circle_join_v1($1, $2, $3, $4)", [CIRCLE, OWNER, JOINER, true]);

    expect(
      await failureOf(
        call("public.set_circle_role_v1($1, $2, $3, $4)", [CIRCLE, JOINER, OWNER, "member"]),
      ),
    ).toBe("42501");
    expect(
      await failureOf(
        call("public.set_circle_role_v1($1, $2, $3, $4)", [CIRCLE, OWNER, OWNER, "member"]),
      ),
    ).toBe("42501");
    expect(
      await failureOf(
        call("public.set_circle_role_v1($1, $2, $3, $4)", [CIRCLE, OWNER, JOINER, "owner"]),
      ),
    ).toBe("22023");

    expect(
      await call("public.set_circle_role_v1($1, $2, $3, $4)", [CIRCLE, OWNER, JOINER, "moderator"]),
    ).toMatchObject({
      role: "moderator",
    });
  });

  it("restricts charter and settings edits to owners and moderators", async () => {
    expect(
      await failureOf(
        call("public.update_circle_charter_v1($1, $2, $3)", [CIRCLE, STRANGER, "Hijacked"]),
      ),
    ).toBe("42501");
    expect(
      await failureOf(
        call("public.update_circle_settings_v1($1, $2, $3, $4)", [
          CIRCLE,
          STRANGER,
          "invite",
          "moderators",
        ]),
      ),
    ).toBe("42501");

    const charter = await call<{ charter: string }>("public.update_circle_charter_v1($1, $2, $3)", [
      CIRCLE,
      OWNER,
      "Ship something every week.",
    ]);
    expect(charter.charter).toBe("Ship something every week.");

    const settings = await call<{ join_policy: string; post_policy: string }>(
      "public.update_circle_settings_v1($1, $2, $3, $4)",
      [CIRCLE, OWNER, "invite", "moderators"],
    );
    expect(settings).toMatchObject({ join_policy: "invite", post_policy: "moderators" });
  });

  it("honours the invite-only policy and reports unknown Circles", async () => {
    await call("public.update_circle_settings_v1($1, $2, $3, $4)", [
      CIRCLE,
      OWNER,
      "invite",
      "members",
    ]);
    expect(await failureOf(call("public.request_circle_join_v1($1, $2)", [CIRCLE, JOINER]))).toBe(
      "42501",
    );

    expect(
      await failureOf(call("public.request_circle_join_v1($1, $2)", ["circle-missing", JOINER])),
    ).toBe("P0002");
    expect(
      await failureOf(
        call("public.decide_circle_join_v1($1, $2, $3, $4)", [CIRCLE, OWNER, STRANGER, true]),
      ),
    ).toBe("P0002");
  });

  it("is unreachable from client roles", async () => {
    const privileges = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_schema = 'public' AND routine_name LIKE '%circle%'`,
    );
    const grantees = privileges.rows.map((row) => row.grantee);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(grantees).not.toContain(role);
    }
  });
});
