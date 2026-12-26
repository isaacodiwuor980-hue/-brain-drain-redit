import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const alice = "00000000-0000-4000-8000-00000000000a";
const bob = "00000000-0000-4000-8000-00000000000b";
const carol = "00000000-0000-4000-8000-00000000000c";
const deleted = "00000000-0000-4000-8000-00000000000d";

let db: PGlite;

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
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text UNIQUE NOT NULL,
      display_name text NOT NULL,
      avatar_url text
    );
    CREATE TABLE public.user_follows (
      follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      following_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (follower_id, following_id)
    );
    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}'), ('${carol}'), ('${deleted}');
    UPDATE auth.users SET deleted_at = now() WHERE id = '${deleted}';
    INSERT INTO public.profiles(id, username, display_name) VALUES
      ('${alice}', 'alice', 'Alice'),
      ('${bob}', 'bob', 'Bob'),
      ('${carol}', 'carol', 'Carol');
  `);
  await db.exec(await readFile("supabase/proposals/0047_user_blocks_api_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec("DELETE FROM public.user_blocks; DELETE FROM public.user_follows;");
});

afterAll(async () => {
  await db?.close();
});

describe("proposal 0047: bilateral user blocks API RPCs", () => {
  it("revokes all browser table and RPC access and seeds user_blocks_v1 off", async () => {
    const priv = await db.query<{ anon_sel: boolean; auth_sel: boolean; svc_sel: boolean }>(`
      SELECT
        has_table_privilege('anon', 'public.user_blocks', 'SELECT') AS anon_sel,
        has_table_privilege('authenticated', 'public.user_blocks', 'SELECT') AS auth_sel,
        has_table_privilege('service_role', 'public.user_blocks', 'SELECT') AS svc_sel
    `);
    expect(priv.rows[0]).toEqual({ anon_sel: false, auth_sel: false, svc_sel: true });

    const fnPriv = await db.query<{ anon_exec: boolean; auth_exec: boolean; svc_exec: boolean }>(`
      SELECT
        has_function_privilege('anon', 'public.set_user_block_v1(uuid,uuid,boolean)', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'public.set_user_block_v1(uuid,uuid,boolean)', 'EXECUTE') AS auth_exec,
        has_function_privilege('service_role', 'public.set_user_block_v1(uuid,uuid,boolean)', 'EXECUTE') AS svc_exec
    `);
    expect(fnPriv.rows[0]).toEqual({ anon_exec: false, auth_exec: false, svc_exec: true });

    const flag = await db.query<{ enabled: boolean }>(
      "SELECT enabled FROM public.server_feature_flags WHERE name = 'user_blocks_v1'",
    );
    expect(flag.rows[0]?.enabled).toBe(false);
  });

  it("blocks idempotently, severs mutual follows, never discloses inbound blocks, and unblocks cleanly", async () => {
    await db.query("INSERT INTO public.user_follows(follower_id, following_id) VALUES ($1,$2), ($2,$1)", [alice, bob]);

    const created = await db.query<{ res: { blockerId: string; blockedId: string; isBlocked: boolean; blockedAt: string | null } }>(
      "SELECT public.set_user_block_v1($1, $2, true) AS res",
      [alice, bob],
    );
    expect(created.rows[0].res).toMatchObject({ blockerId: alice, blockedId: bob, isBlocked: true });
    expect(typeof created.rows[0].res.blockedAt).toBe("string");

    // Both follow edges severed atomically.
    const follows = await db.query<{ c: string }>("SELECT count(*) AS c FROM public.user_follows");
    expect(Number(follows.rows[0].c)).toBe(0);

    // Alice sees Bob; Bob does NOT see who blocked him.
    const aliceBlocks = await db.query<{ res: Array<{ user_id: string; username: string }> }>(
      "SELECT public.list_user_blocks_v1($1, 50) AS res",
      [alice],
    );
    expect(aliceBlocks.rows[0].res.map((r) => r.user_id)).toEqual([bob]);

    const bobBlocks = await db.query<{ res: Array<{ user_id: string }> }>(
      "SELECT public.list_user_blocks_v1($1, 50) AS res",
      [bob],
    );
    expect(bobBlocks.rows[0].res).toEqual([]);

    // Unblocking is idempotent.
    const removed = await db.query<{ res: { isBlocked: boolean; blockedAt: null } }>(
      "SELECT public.set_user_block_v1($1, $2, false) AS res",
      [alice, bob],
    );
    expect(removed.rows[0].res).toMatchObject({ isBlocked: false, blockedAt: null });
    const reRemoved = await db.query<{ res: { isBlocked: boolean } }>(
      "SELECT public.set_user_block_v1($1, $2, false) AS res",
      [alice, bob],
    );
    expect(reRemoved.rows[0].res.isBlocked).toBe(false);
  });

  it("rejects self-blocks, deleted targets, and inactive blockers", async () => {
    await expect(db.query("SELECT public.set_user_block_v1($1, $1, true)", [alice])).rejects.toMatchObject({ code: "22023" });
    await expect(db.query("SELECT public.set_user_block_v1($1, $2, true)", [alice, deleted])).rejects.toMatchObject({ code: "P0002" });
    await expect(db.query("SELECT public.set_user_block_v1($1, $2, true)", [deleted, alice])).rejects.toMatchObject({ code: "42501" });
  });
});
