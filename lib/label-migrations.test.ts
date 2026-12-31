import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vitest";

const sql = (name: string) => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8");

test("label settings and comment source votes apply and enforce their rules", async () => {
  const db = new PGlite();
  const a = "00000000-0000-4000-8000-000000000001", b = "00000000-0000-4000-8000-000000000002";
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA private;
    CREATE TABLE public.comments(id text PRIMARY KEY, post_id text, user_id uuid, deleted_at timestamptz);
    CREATE TABLE public.user_blocks(blocker_id uuid, blocked_id uuid);
    CREATE FUNCTION private.can_view_post_v1(text, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT $1 = ''visible''';
    INSERT INTO auth.users VALUES ('${a}'), ('${b}');
    INSERT INTO public.comments VALUES ('c1','visible','${a}',NULL), ('c2','hidden','${a}',NULL);
  `);
  await db.exec(sql("20261225100000_profile_label_settings_v1.sql"));
  await db.exec(sql("20261225110000_comment_source_votes_v1.sql"));
  const vote = async (user: string, comment: string, source: string | null) =>
    (await db.query<{ r: unknown }>("SELECT public.set_comment_source_vote_v1($1,$2,$3) r", [user, comment, source])).rows[0].r;

  expect(await vote(b, "c1", "house")).toEqual({ houseVotes: 1, mouthVotes: 0, mine: "house" });
  expect(await vote(b, "c1", "mouth")).toEqual({ houseVotes: 0, mouthVotes: 1, mine: "mouth" });
  expect(await vote(b, "c1", null)).toEqual({ houseVotes: 0, mouthVotes: 0, mine: null });
  expect(await vote(b, "c2", "house")).toBeNull();
  await expect(vote(a, "c1", "house")).rejects.toThrow("own comment");

  await db.query("SELECT public.set_profile_label_settings_v1($1,true,false)", [a]);
  await db.query("SELECT public.set_profile_label_settings_v1($1,false,true)", [a]);
  expect((await db.query("SELECT show_expertise, show_social_style FROM public.profile_label_settings")).rows)
    .toEqual([{ show_expertise: false, show_social_style: true }]);
  await db.close();
});
