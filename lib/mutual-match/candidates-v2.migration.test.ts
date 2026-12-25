import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vitest";
import { tagVariants } from "./tags";

test("two-way candidates survive the pool limit ahead of newer one-way ones", async () => {
  const db = new PGlite();
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_discoverable boolean DEFAULT true,
      offers_tags text[], needs_tags text[], h3_res6 text, h3_res8 text, created_at timestamptz, mutual_match_opt_in boolean NOT NULL DEFAULT true);
    CREATE TABLE public.user_blocks(blocker_id uuid, blocked_id uuid);
    INSERT INTO public.profiles(id, offers_tags, needs_tags, created_at) VALUES
      ('${id(1)}', '{farming}', '{math_help}', now()),
      ('${id(2)}', '{math_tutoring}', '{farming}', now() - interval '1 year'),
      ('${id(3)}', '{maths}', '{}', now()),
      ('${id(4)}', '{design}', '{}', now());
  `);
  await db.exec(readFileSync(new URL("../../supabase/migrations/20261225120000_mutual_match_candidates_v2.sql", import.meta.url), "utf8"));
  const run = async (limit: number) => (await db.query<{ v: string }>(
    "SELECT public.mutual_match_candidates_v2($1,$2,$3,'{}','{}',$4) v",
    [id(1), tagVariants(["farming"]), tagVariants(["math_help"]), limit],
  )).rows.map((r) => r.v);

  expect(await run(1)).toEqual([id(2)]);
  expect(await run(10)).toEqual([id(2), id(3)]);
  // Opting out hides a person, and stops them searching.
  await db.exec(`UPDATE public.profiles SET mutual_match_opt_in = false WHERE id = '${id(2)}'`);
  expect(await run(10)).toEqual([id(3)]);
  await db.exec(`UPDATE public.profiles SET mutual_match_opt_in = false WHERE id = '${id(1)}'`);
  expect(await run(10)).toEqual([]);
  await db.close();
});
