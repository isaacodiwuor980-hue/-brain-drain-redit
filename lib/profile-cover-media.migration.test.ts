import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY,
      username text NOT NULL,
      avatar_url text
    );
    INSERT INTO public.profiles(id,username)
    VALUES ('00000000-0000-4000-8000-000000000001','existing-user');
  `);
  await db.exec(await readFile("supabase/migrations/20261215130100_profile_cover_media_column_v1.sql", "utf8"));
});

afterAll(async () => { await db.close(); });

describe("profile cover media migration", () => {
  it("adds nullable cover_url without changing existing profile data", async () => {
    const rows = await db.query<{ username: string; cover_url: string | null }>(
      "SELECT username, cover_url FROM public.profiles WHERE username='existing-user'",
    );
    expect(rows.rows).toEqual([{ username: "existing-user", cover_url: null }]);
  });

  it("supports the API's owner-scoped cover URL write", async () => {
    await db.query(
      "UPDATE public.profiles SET cover_url='https://cdn.example/cover.webp' WHERE id='00000000-0000-4000-8000-000000000001'",
    );
    const rows = await db.query<{ cover_url: string | null }>(
      "SELECT cover_url FROM public.profiles WHERE id='00000000-0000-4000-8000-000000000001'",
    );
    expect(rows.rows[0].cover_url).toBe("https://cdn.example/cover.webp");
  });
});
