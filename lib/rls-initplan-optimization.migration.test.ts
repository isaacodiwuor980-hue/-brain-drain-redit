import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migration = await readFile("supabase/migrations/0015_rls_initplan_optimization.sql", "utf8");

describe("RLS initplan optimization migration", () => {
  it("preserves policy count and owner isolation while wrapping auth calls", async () => {
    const db = new PGlite();
    const ownerA = "00000000-0000-4000-8000-000000000001";
    const ownerB = "00000000-0000-4000-8000-000000000002";
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE SCHEMA auth;
        CREATE FUNCTION auth.uid() RETURNS uuid
          LANGUAGE sql STABLE
          AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        CREATE TABLE public.policy_test(id text PRIMARY KEY, owner_id uuid NOT NULL);
        ALTER TABLE public.policy_test ENABLE ROW LEVEL SECURITY;
        INSERT INTO public.policy_test(id, owner_id) VALUES ('a', '${ownerA}'), ('b', '${ownerB}');
        CREATE POLICY owner_read ON public.policy_test
          FOR SELECT TO authenticated USING (auth.uid() = owner_id);
        CREATE POLICY owner_write ON public.policy_test
          FOR ALL TO authenticated USING (auth.uid() = owner_id);
        CREATE POLICY anonymous_read ON public.policy_test
          FOR SELECT TO public
          USING (current_setting('request.jwt.claim.role', true) = 'anon');
      `);
      await db.exec("GRANT SELECT ON public.policy_test TO authenticated");
      const before = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='public' AND tablename='policy_test'");
      await db.exec(migration);
      const after = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='public' AND tablename='policy_test'");
      expect(after.rows[0].count).toBe(before.rows[0].count);

      const policies = await db.query<{ qual: string | null; with_check: string | null }>("SELECT qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='policy_test'");
      expect(policies.rows.some((row) => String(row.qual ?? '').toLowerCase().includes('select auth.uid()'))).toBe(true);
      expect(policies.rows.some((row) => String(row.qual ?? '').toLowerCase().includes('select current_setting('))).toBe(true);

      await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ownerA}', false);`);
      const ownerRows = await db.query("SELECT id FROM public.policy_test ORDER BY id");
      expect(ownerRows.rows).toEqual([{ id: 'a' }]);
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '${ownerB}', false);`);
      const otherRows = await db.query("SELECT id FROM public.policy_test ORDER BY id");
      expect(otherRows.rows).toEqual([{ id: 'b' }]);
      await db.exec("RESET ROLE");
    } finally {
      await db.close();
    }
  });
});
