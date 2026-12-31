import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, test } from "vitest";

const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [me, target, ana, ben, hidden, blocked, stranger] = [1, 2, 3, 4, 5, 6, 7].map(id);
type Result = { mutual: boolean; followsYou: boolean; youFollow: boolean; count: number; people: { id: string }[] };
let db: PGlite;

const follow = (a: string, b: string) =>
  db.query("INSERT INTO public.user_follows(follower_id, following_id) VALUES ($1,$2)", [a, b]);

async function mutuals(viewer = me, other = target, limit = 3) {
  const rows = await db.query<{ r: Result }>("SELECT public.get_mutual_followers_v1($1,$2,$3) AS r", [viewer, other, limit]);
  return rows.rows[0].r;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, display_name text, avatar_url text, is_discoverable boolean NOT NULL DEFAULT true);
    CREATE TABLE public.user_follows (follower_id uuid, following_id uuid, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (follower_id, following_id));
    CREATE TABLE public.user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
  `);
  await db.exec(await readFile("supabase/migrations/20261225090000_mutual_followers_v1.sql", "utf8"));
  for (const user of [me, target, ana, ben, hidden, blocked, stranger]) {
    await db.query("INSERT INTO public.profiles(id, username, is_discoverable) VALUES ($1,$2,$3)", [user, `u${user.slice(-2)}`, user !== hidden]);
  }
  for (const friend of [ana, ben, hidden, blocked]) { await follow(me, friend); await follow(friend, target); }
  await follow(stranger, target);
  await follow(target, me);
  await db.query("INSERT INTO public.user_blocks VALUES ($1,$2)", [blocked, me]);
});
afterAll(() => db.close());

test("lists only visible, unblocked people you follow who follow the target", async () => {
  const result = await mutuals();
  expect(result.count).toBe(2);
  expect(result.people.map((p) => p.id).sort()).toEqual([ana, ben]);
  expect((await mutuals(me, target, 1)).people).toHaveLength(1);
});

test("mutual is true only when both follow each other", async () => {
  expect(await mutuals()).toMatchObject({ followsYou: true, youFollow: false, mutual: false });
  await follow(me, target);
  expect(await mutuals()).toMatchObject({ youFollow: true, mutual: true });
});

test("hidden or blocked targets are unavailable", async () => {
  await expect(mutuals(me, hidden)).rejects.toThrow(/unavailable/);
  await expect(mutuals(me, blocked)).rejects.toThrow(/unavailable/);
});
