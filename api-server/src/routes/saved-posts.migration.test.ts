import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Replays proposal 0031 (cross-device saved posts) against a disposable database.
 * Proves the properties the route relies on: owner isolation, idempotent saves,
 * stable ordering, a hard limit, cascade on post deletion, and that the table
 * cannot be reached by client roles.
 */

const ALICE = "00000000-0000-4000-8000-00000000000a";
const BOB = "00000000-0000-4000-8000-00000000000b";
const GONE = "00000000-0000-4000-8000-00000000000c";

let db: PGlite;

async function setSaved(owner: string, postId: string, saved: boolean) {
  const { rows } = await db.query<{ result: Record<string, unknown> }>(
    "SELECT public.set_saved_post_v1($1, $2, $3) AS result",
    [owner, postId, saved],
  );
  return rows[0].result;
}

async function listSaved(owner: string, limit = 50) {
  const { rows } = await db.query<{ result: Array<{ post_id: string; saved_at: string }> }>(
    "SELECT public.list_saved_posts_v1($1, $2) AS result",
    [owner, limit],
  );
  return rows[0].result;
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
      banned_until timestamptz
    );
    INSERT INTO auth.users(id) VALUES ('${ALICE}'), ('${BOB}'), ('${GONE}');
    UPDATE auth.users SET deleted_at = now() WHERE id = '${GONE}';

    CREATE TABLE public.posts (id text PRIMARY KEY);
    INSERT INTO public.posts(id) VALUES ('post-1'), ('post-2'), ('post-3');
  `);
  await db.exec(await readFile("supabase/proposals/0031_saved_posts_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("saved posts (proposal replay)", () => {
  it("saves and lists per owner, newest first", async () => {
    const first = await setSaved(ALICE, "post-1", true);
    expect(first).toMatchObject({ post_id: "post-1", saved: true, unchanged: false });
    expect(typeof first.saved_at).toBe("string");

    await db.query("SELECT pg_sleep(0.01)");
    await setSaved(ALICE, "post-3", true);

    const alice = await listSaved(ALICE);
    expect(alice.map((row) => row.post_id)).toEqual(["post-3", "post-1"]);

    // Bob sees nothing: saves are owner-scoped.
    expect(await listSaved(BOB)).toEqual([]);
  });

  it("treats a repeated save as unchanged and keeps the original timestamp", async () => {
    const before = await listSaved(ALICE);
    const repeat = await setSaved(ALICE, "post-1", true);
    expect(repeat).toMatchObject({ post_id: "post-1", saved: true, unchanged: true });
    const after = await listSaved(ALICE);
    expect(after).toEqual(before);
  });

  it("unsaves idempotently", async () => {
    const removed = await setSaved(ALICE, "post-1", false);
    expect(removed).toMatchObject({ post_id: "post-1", saved: false, saved_at: null });
    expect((await listSaved(ALICE)).map((row) => row.post_id)).toEqual(["post-3"]);

    const again = await setSaved(ALICE, "post-1", false);
    expect(again).toMatchObject({ post_id: "post-1", saved: false, unchanged: true });
  });

  it("caps the list at the requested limit", async () => {
    await setSaved(ALICE, "post-2", true);
    const limited = await listSaved(ALICE, 1);
    expect(limited).toHaveLength(1);
    // post-2 was saved most recently, so it leads the list.
    expect(limited[0].post_id).toBe("post-2");
  });

  it("rejects unknown posts, malformed ids and deleted accounts", async () => {
    const codes: string[] = [];
    for (const call of [
      () => setSaved(ALICE, "missing", true),
      () => setSaved(ALICE, "not a valid id!", true),
      () => setSaved(GONE, "post-1", true),
    ]) {
      try {
        await call();
        codes.push("no-error");
      } catch (error) {
        codes.push(String((error as { code?: string }).code));
      }
    }
    expect(codes).toEqual(["P0002", "22023", "42501"]);
  });

  it("drops bookmarks when the post is deleted", async () => {
    await db.exec("DELETE FROM public.posts WHERE id = 'post-3'");
    expect((await listSaved(ALICE)).map((row) => row.post_id)).not.toContain("post-3");
  });

  it("is unreachable from client roles", async () => {
    const privileges = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_name IN ('set_saved_post_v1', 'list_saved_posts_v1')`,
    );
    const grantees = privileges.rows.map((row) => row.grantee);
    expect(grantees).not.toContain("anon");
    expect(grantees).not.toContain("authenticated");
    expect(grantees).not.toContain("service_role");
  });
});
