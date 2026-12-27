import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.server_feature_flags(
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');
  `);
  await db.exec(await readFile("supabase/migrations/0028_uuid_native_follow_graph.sql", "utf8"));
}, 30000);

beforeEach(async () => {
  await db.query("DELETE FROM public.user_follows");
});

afterAll(async () => {
  await db?.close();
});

describe("UUID-native follow graph migration (synthetic PGlite only)", () => {
  it("creates idempotent follow and unfollow desired states", async () => {
    const first = await db.query<{ result: Record<string, unknown> }>(
      "SELECT public.set_user_follow_v1($1,$2,true) AS result",
      [alice, bob],
    );
    expect(first.rows[0].result).toMatchObject({ followerId: alice, followingId: bob, isFollowing: true });

    const repeated = await db.query<{ result: Record<string, unknown> }>(
      "SELECT public.set_user_follow_v1($1,$2,true) AS result",
      [alice, bob],
    );
    expect(repeated.rows[0].result).toMatchObject({ isFollowing: true });
    expect((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM public.user_follows")).rows[0].count).toBe(1);

    const removed = await db.query<{ result: Record<string, unknown> }>(
      "SELECT public.set_user_follow_v1($1,$2,false) AS result",
      [alice, bob],
    );
    expect(removed.rows[0].result).toMatchObject({ isFollowing: false });
    expect((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM public.user_follows")).rows[0].count).toBe(0);
  });

  it("rejects self-follows and missing users", async () => {
    await expect(db.query("SELECT public.set_user_follow_v1($1,$1,true)", [alice]))
      .rejects.toMatchObject({ code: "22023" });
    await expect(db.query(
      "SELECT public.set_user_follow_v1($1,$2,true)",
      [alice, "00000000-0000-4000-8000-000000000099"],
    )).rejects.toMatchObject({ code: "P0002" });
  });

  it("keeps browser roles unable to read or write and service_role read-only", async () => {
    const privileges = await db.query(`
      SELECT
        has_table_privilege('anon','public.user_follows','SELECT') AS anon_select,
        has_table_privilege('authenticated','public.user_follows','SELECT') AS auth_select,
        has_table_privilege('service_role','public.user_follows','SELECT') AS service_select,
        has_table_privilege('service_role','public.user_follows','INSERT') AS service_insert,
        has_table_privilege('service_role','public.user_follows','DELETE') AS service_delete,
        has_function_privilege('authenticated','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS auth_execute,
        has_function_privilege('service_role','public.set_user_follow_v1(uuid,uuid,boolean)','EXECUTE') AS service_execute
    `);
    expect(privileges.rows).toEqual([{
      anon_select: false,
      auth_select: false,
      service_select: true,
      service_insert: false,
      service_delete: false,
      auth_execute: false,
      service_execute: true,
    }]);
    await db.exec("SET ROLE service_role");
    try {
      await expect(db.query(
        "INSERT INTO public.user_follows(follower_id,following_id) VALUES ($1,$2)",
        [alice,bob],
      )).rejects.toMatchObject({ code: "42501" });
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("seeds the Following rollout flag disabled", async () => {
    const flags = await db.query(
      "SELECT enabled FROM public.server_feature_flags WHERE name='following_feed_v1'",
    );
    expect(flags.rows).toEqual([{ enabled: false }]);
  });
});
