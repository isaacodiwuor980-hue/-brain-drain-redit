import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Pins the mutual-match profile column migration: additive defaults leave
 * existing rows untouched, the API-server write path works, and browser
 * roles receive no column grant for the new tag arrays.
 */

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text NOT NULL UNIQUE,
      bio text NOT NULL DEFAULT ''
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO service_role;
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001');
    INSERT INTO public.profiles(id, username, bio)
    VALUES ('00000000-0000-4000-8000-000000000001', 'existing-user', 'hello');
  `);
  await db.exec(
    await readFile(
      "supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql",
      "utf8",
    ),
  );
}, 30000);

afterAll(async () => {
  await db.close();
});

describe("mutual-match profile fields migration", () => {
  it("defaults existing profile rows to empty tag arrays without touching data", async () => {
    const rows = await db.query<{
      username: string;
      bio: string;
      offers_tags: string[];
      needs_tags: string[];
      accessibility_tags: string[];
    }>(
      "SELECT username, bio, offers_tags, needs_tags, accessibility_tags FROM public.profiles",
    );
    expect(rows.rows).toEqual([
      {
        username: "existing-user",
        bio: "hello",
        offers_tags: [],
        needs_tags: [],
        accessibility_tags: [],
      },
    ]);
  });

  it("supports the API server's normalized tag write and read", async () => {
    await db.query(
      "UPDATE public.profiles SET offers_tags = $1, needs_tags = $2 WHERE id = $3",
      [["math_tutoring", "farming"], ["math_help"], "00000000-0000-4000-8000-000000000001"],
    );
    const rows = await db.query<{ offers_tags: string[]; needs_tags: string[] }>(
      "SELECT offers_tags, needs_tags FROM public.profiles WHERE username = 'existing-user'",
    );
    expect(rows.rows[0]).toEqual({
      offers_tags: ["math_tutoring", "farming"],
      needs_tags: ["math_help"],
    });
  });

  it("creates GIN indexes so overlap prefiltering stays index-backed", async () => {
    const indexes = await db.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'profiles'",
    );
    const names = indexes.rows.map((row) => row.indexname);
    expect(names).toContain("profiles_offers_tags_gin_idx");
    expect(names).toContain("profiles_needs_tags_gin_idx");
    expect(names).toContain("profiles_accessibility_tags_gin_idx");
  });

  it("grants browser roles no access to the new tag columns", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const column of ["offers_tags", "needs_tags", "accessibility_tags"]) {
        const rows = await db.query<{ has_priv: boolean }>(
          "SELECT has_column_privilege($1, 'public.profiles', $2, 'SELECT') AS has_priv",
          [role, column],
        );
        expect(rows.rows[0].has_priv, `${role} must not read ${column}`).toBe(false);
      }
    }
    // The API server path (service_role) must keep working.
    const rows = await db.query<{ has_priv: boolean }>(
      "SELECT has_column_privilege('service_role', 'public.profiles', 'offers_tags', 'SELECT') AS has_priv",
    );
    expect(rows.rows[0].has_priv).toBe(true);
  });

  it("is idempotent when re-run", async () => {
    const sql = await readFile(
      "supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql",
      "utf8",
    );
    await expect(db.exec(sql)).resolves.toBeDefined();
    const columns = await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'profiles' AND column_name IN ('offers_tags', 'needs_tags', 'accessibility_tags')",
    );
    expect(columns.rows.map((row) => row.column_name).sort()).toEqual([
      "accessibility_tags",
      "needs_tags",
      "offers_tags",
    ]);
  });
});
