import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migration = await readFile("supabase/migrations/0018_pgvector_extensions_search_path.sql", "utf8");

describe("pgvector extension schema migration", () => {
  it("is safe when pgvector is absent and updates any match_skills search path", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE SCHEMA auth;
        CREATE SCHEMA extensions;
        CREATE TYPE public.vector AS (value integer);
        CREATE FUNCTION public.match_skills(query_embedding public.vector, match_count integer)
          RETURNS TABLE(id integer)
          LANGUAGE sql
          AS $$ SELECT 1 WHERE false $$;
      `);
      await db.exec(migration);
      const result = await db.query<{ proconfig: string[] | null }>(`
        SELECT proconfig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'match_skills'
      `);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].proconfig).toContain("search_path=pg_catalog, extensions, public");
    } finally {
      await db.close();
    }
  });
});
