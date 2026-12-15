import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text NOT NULL UNIQUE
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002');
    INSERT INTO public.profiles(id, username) VALUES
      ('00000000-0000-4000-8000-000000000001', 'existing-user');
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO service_role;
  `);
  await db.exec(await readFile("supabase/migrations/20261215130000_account_discoverability_v1.sql", "utf8"));
});

afterAll(async () => {
  await db.close();
});

describe("account discoverability migration", () => {
  it("defaults existing and new profiles to discoverable without changing service access", async () => {
    const rows = await db.query<{ username: string; is_discoverable: boolean }>(
      "SELECT username, is_discoverable FROM public.profiles ORDER BY username",
    );
    expect(rows.rows).toEqual([{ username: "existing-user", is_discoverable: true }]);

    await db.query(
      "INSERT INTO public.profiles(id, username) VALUES ('00000000-0000-4000-8000-000000000002', 'new-user')",
    );
    const created = await db.query<{ is_discoverable: boolean }>(
      "SELECT is_discoverable FROM public.profiles WHERE username='new-user'",
    );
    expect(created.rows[0].is_discoverable).toBe(true);
    expect(await db.query("SELECT has_table_privilege('service_role', 'public.profiles', 'UPDATE') AS allowed"))
      .toMatchObject({ rows: [{ allowed: true }] });
  });

  it("persists an explicit owner opt-out and creates the partial search index", async () => {
    await db.query("UPDATE public.profiles SET is_discoverable=false WHERE username='existing-user'");
    const result = await db.query<{ is_discoverable: boolean }>(
      "SELECT is_discoverable FROM public.profiles WHERE username='existing-user'",
    );
    expect(result.rows[0].is_discoverable).toBe(false);
    const index = await db.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='profiles_discoverable_username_idx') AS exists",
    );
    expect(index.rows[0].exists).toBe(true);
  });

  it("does not expose the profile table directly to browser database roles", async () => {
    const result = await db.query<{ anon_select: boolean; authenticated_select: boolean }>(`
      SELECT
        has_table_privilege('anon', 'public.profiles', 'SELECT') AS anon_select,
        has_table_privilege('authenticated', 'public.profiles', 'SELECT') AS authenticated_select
    `);
    expect(result.rows[0]).toEqual({ anon_select: false, authenticated_select: false });
  });
});
