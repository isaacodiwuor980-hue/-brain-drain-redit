import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Replays proposal 0029 (owner content removal) against a disposable database
 * with a fixture of the objects it depends on. Nothing here touches a real
 * database: the point is to prove the SQL itself enforces authorship,
 * idempotency and the audit trail before anyone applies it.
 */

const AUTHOR = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const DELETED_AUTHOR = "00000000-0000-4000-8000-000000000003";
const REQUEST = "10000000-0000-4000-8000-000000000001";

let db: PGlite;

async function remove(postId: string, author: string, requestId: string) {
  return db.query<{ result: Record<string, unknown> }>(
    "SELECT public.remove_own_post_v1($1, $2, $3) AS result",
    [postId, author, requestId],
  );
}

async function failureOf(promise: Promise<unknown>): Promise<string> {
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
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      deleted_at timestamptz,
      banned_until timestamptz,
      is_anonymous boolean
    );
    INSERT INTO auth.users(id, deleted_at, banned_until, is_anonymous) VALUES
      ('${AUTHOR}', NULL, NULL, false),
      ('${OTHER}', NULL, NULL, false),
      ('${DELETED_AUTHOR}', now(), NULL, false);

    CREATE TABLE public.posts (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE
    );
    CREATE TABLE public.post_moderation_state (
      post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'visible', 'hidden', 'deleted')),
      decided_by uuid,
      reason_code text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.posts(id, user_id) VALUES ('post-1', '${AUTHOR}'), ('post-2', '${OTHER}');
    INSERT INTO public.post_moderation_state(post_id, status)
      VALUES ('post-1', 'visible'), ('post-2', 'visible');
  `);
  await db.exec(await readFile("supabase/proposals/0029_owner_post_removal_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec(`
    UPDATE public.post_moderation_state SET status = 'visible', decided_by = NULL, reason_code = NULL;
    DELETE FROM public.post_self_removals;
  `);
});

describe("remove_own_post_v1 (proposal replay)", () => {
  it("removes the author's own post and records the audit row", async () => {
    const { rows } = await remove("post-1", AUTHOR, REQUEST);
    const result = rows[0].result;

    expect(result).toMatchObject({
      post_id: "post-1",
      previous_status: "visible",
      status: "deleted",
      replayed: false,
    });

    const state = await db.query<{ status: string; decided_by: string; reason_code: string }>(
      "SELECT status, decided_by, reason_code FROM public.post_moderation_state WHERE post_id = 'post-1'",
    );
    expect(state.rows[0]).toMatchObject({
      status: "deleted",
      reason_code: "author_removed",
    });

    const audit = await db.query<{ author_id: string; previous_status: string }>(
      "SELECT author_id, previous_status FROM public.post_self_removals WHERE post_id = 'post-1'",
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ author_id: AUTHOR, previous_status: "visible" });
  });

  it("refuses another author's post and leaves it visible", async () => {
    expect(await failureOf(remove("post-2", AUTHOR, REQUEST))).toBe("42501");

    const state = await db.query<{ status: string }>(
      "SELECT status FROM public.post_moderation_state WHERE post_id = 'post-2'",
    );
    expect(state.rows[0].status).toBe("visible");
    const audit = await db.query("SELECT 1 FROM public.post_self_removals");
    expect(audit.rows).toHaveLength(0);
  });

  it("refuses an author whose Auth account was deleted", async () => {
    // The row belongs to a live account, but the caller is a deleted identity.
    expect(await failureOf(remove("post-1", DELETED_AUTHOR, REQUEST))).toBe("42501");
  });

  it("replays the same request without writing a second audit row", async () => {
    await remove("post-1", AUTHOR, REQUEST);
    const { rows } = await remove("post-1", AUTHOR, REQUEST);
    expect(rows[0].result).toMatchObject({ status: "deleted", replayed: true });

    const audit = await db.query("SELECT 1 FROM public.post_self_removals");
    expect(audit.rows).toHaveLength(1);
  });

  it("reports an already-removed post instead of pretending a second removal", async () => {
    await remove("post-1", AUTHOR, REQUEST);
    const code = await failureOf(
      remove("post-1", AUTHOR, "20000000-0000-4000-8000-000000000002"),
    );
    expect(code).toBe("23514");
  });

  it("rejects unknown posts and malformed ids", async () => {
    expect(await failureOf(remove("missing", AUTHOR, REQUEST))).toBe("P0002");
    expect(await failureOf(remove("not a valid id!", AUTHOR, REQUEST))).toBe("22023");
  });

  it("drops the audit row with its post (no orphans)", async () => {
    await remove("post-1", AUTHOR, REQUEST);
    await db.exec("DELETE FROM public.posts WHERE id = 'post-1'");
    const audit = await db.query("SELECT 1 FROM public.post_self_removals");
    expect(audit.rows).toHaveLength(0);

    // Restore the fixture post for the remaining tests.
    await db.exec(`
      INSERT INTO public.posts(id, user_id) VALUES ('post-1', '${AUTHOR}');
      INSERT INTO public.post_moderation_state(post_id, status) VALUES ('post-1', 'visible');
    `);
  });

  it("is not executable by client roles", async () => {
    const grants = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_name = 'remove_own_post_v1'`,
    );
    const grantees = grants.rows.map((row) => row.grantee);
    expect(grantees).not.toContain("anon");
    expect(grantees).not.toContain("authenticated");
  });
});
