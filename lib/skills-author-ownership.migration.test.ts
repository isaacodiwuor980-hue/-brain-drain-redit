import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migration = await readFile("supabase/migrations/0014_skills_author_ownership.sql", "utf8");

describe("skills author ownership migration", () => {
  it("preserves legacy rows but requires valid ownership for new rows", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE TABLE public.skills(
          id text PRIMARY KEY,
          title text NOT NULL,
          status text NOT NULL DEFAULT 'private',
          created_at timestamptz NOT NULL DEFAULT now()
        );
        INSERT INTO public.skills(id, title) VALUES ('legacy-skill', 'Legacy skill');
      `);
      await db.exec(migration);

      const legacy = await db.query<{ id: string; author_id: string | null; updated_at: unknown }>(`
        SELECT id, author_id, updated_at
        FROM public.skills WHERE id = 'legacy-skill'
      `);
      expect(legacy.rows).toHaveLength(1);
      expect(legacy.rows[0].author_id).toBeNull();
      expect(legacy.rows[0].updated_at).toBeTruthy();

      const constraint = await db.query(`
        SELECT convalidated FROM pg_constraint
        WHERE conrelid = 'public.skills'::regclass
          AND conname = 'skills_author_id_required'
      `);
      expect(constraint.rows).toEqual([{ convalidated: false }]);

      const authorId = "00000000-0000-4000-8000-000000000001";
      await db.query("INSERT INTO auth.users(id) VALUES ($1)", [authorId]);
      await expect(
        db.query("INSERT INTO public.skills(id, title) VALUES ('missing-owner', 'No owner')"),
      ).rejects.toMatchObject({ code: "23514" });

      await db.query(
        "INSERT INTO public.skills(id, title, author_id) VALUES ('owned-skill', 'Owned skill', $1)",
        [authorId],
      );
      await db.query("DELETE FROM auth.users WHERE id = $1", [authorId]);
      const owned = await db.query("SELECT id FROM public.skills WHERE id = 'owned-skill'");
      expect(owned.rows).toHaveLength(0);

      // The additive migration is safe to re-run on this schema.
      await db.exec(migration);
    } finally {
      await db.close();
    }
  });
});
