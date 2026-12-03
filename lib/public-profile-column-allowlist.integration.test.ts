import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const proposal = () => readFile("supabase/proposals/0019_public_profile_column_allowlist.sql", "utf8");
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY,
      username text NOT NULL,
      display_name text NOT NULL,
      bio text NOT NULL,
      avatar_url text,
      category text,
      pinned_details text,
      personal_details jsonb NOT NULL DEFAULT '{}'::jsonb,
      family jsonb NOT NULL DEFAULT '{}'::jsonb,
      tags jsonb NOT NULL DEFAULT '{}'::jsonb,
      salt text,
      phone_hash text,
      email_hash text,
      follower_count integer NOT NULL DEFAULT 0,
      following_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON TABLE public.profiles TO anon, authenticated, service_role;
    -- Simulate an accidental column-level grant as well as a broad table grant.
    GRANT SELECT (family, salt, phone_hash) ON TABLE public.profiles TO anon, authenticated;
    CREATE POLICY "profiles are readable by everyone"
      ON public.profiles FOR SELECT USING (true);
    INSERT INTO public.profiles(id,username,display_name,bio,family,salt)
    VALUES (
      '00000000-0000-4000-8000-000000000001',
      'public-user','Public User','Public bio','{"secret":"private"}','private-salt'
    );
  `);
}, 30000);

afterAll(async () => { await db?.close(); });

describe("public profile column allowlist proposal", () => {
  it("preserves public profile reads but blocks private columns for browser roles", async () => {
    const sql = await proposal();
    await db.exec(sql);
    await db.exec(sql); // Reapplication remains safe.

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        const publicRows = await db.query(
          "SELECT id,username,display_name,bio FROM public.profiles"
        );
        expect(publicRows.rows).toHaveLength(1);
        await expect(db.query("SELECT family FROM public.profiles"))
          .rejects.toMatchObject({ code: "42501" });
        await expect(db.query("SELECT salt FROM public.profiles"))
          .rejects.toMatchObject({ code: "42501" });
        await expect(db.query("SELECT phone_hash FROM public.profiles"))
          .rejects.toMatchObject({ code: "42501" });
      } finally {
        await db.exec("RESET ROLE");
      }
    }
  });

  it("preserves server-side profile access for trusted API operations", async () => {
    await db.exec("SET ROLE service_role");
    try {
      const rows = await db.query("SELECT family,salt FROM public.profiles");
      expect(rows.rows).toEqual([{ family: { secret: "private" }, salt: "private-salt" }]);
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("stops on schema drift instead of granting an incomplete public projection", async () => {
    const driftDb = new PGlite();
    try {
      await driftDb.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE TABLE public.profiles(id uuid PRIMARY KEY, username text);
      `);
      await expect(driftDb.exec(await proposal())).rejects.toThrow(/profiles public projection schema drift/);
    } finally {
      await driftDb.close();
    }
  });
});
