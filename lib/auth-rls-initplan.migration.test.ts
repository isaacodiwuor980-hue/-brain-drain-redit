import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migration = () => readFile(
  "supabase/migrations/20261213180000_optimize_auth_rls_initplans.sql",
  "utf8",
);

describe("auth.uid RLS initplan optimization", () => {
  it("wraps direct identity calls without changing policy roles or data", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE SCHEMA auth;
        CREATE FUNCTION auth.uid() RETURNS uuid
          LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;
        CREATE TABLE public.check_ins(id integer PRIMARY KEY, user_id uuid NOT NULL);
        INSERT INTO public.check_ins VALUES (1, '11111111-1111-4111-8111-111111111111');
        ALTER TABLE public.check_ins ENABLE ROW LEVEL SECURITY;
        GRANT SELECT, INSERT, UPDATE ON public.check_ins TO authenticated;
        CREATE POLICY "direct select" ON public.check_ins
          FOR SELECT TO authenticated USING (auth.uid() = user_id);
        CREATE POLICY "direct insert" ON public.check_ins
          FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
        CREATE POLICY "already wrapped" ON public.check_ins
          FOR UPDATE TO authenticated
          USING ((SELECT auth.uid()) = user_id)
          WITH CHECK ((SELECT auth.uid()) = user_id);
      `);

      await db.exec(await migration());

      const policies = await db.query<{
        policyname: string;
        roles: string[];
        qual: string | null;
        with_check: string | null;
      }>(`
        SELECT policyname, roles, qual, with_check
        FROM pg_catalog.pg_policies
        WHERE schemaname='public' AND tablename='check_ins'
        ORDER BY policyname
      `);
      expect(policies.rows).toHaveLength(3);
      for (const policy of policies.rows) {
        expect(policy.roles).toEqual(["authenticated"]);
        for (const expression of [policy.qual, policy.with_check]) {
          if (expression?.includes("auth.uid()")) {
            expect(expression).toContain("SELECT auth.uid()");
            expect(expression.match(/SELECT auth\.uid\(\)/g)).toHaveLength(
              expression.match(/SELECT auth\.uid\(\)/g)!.length,
            );
          }
        }
      }

      const directCalls = await db.query<{ count: number }>(`
        SELECT count(*)::int AS count
        FROM pg_catalog.pg_policies
        WHERE schemaname='public' AND tablename='check_ins'
          AND (
            (coalesce(qual,'') LIKE '%auth.uid()%' AND coalesce(qual,'') NOT LIKE '%SELECT auth.uid()%')
            OR
            (coalesce(with_check,'') LIKE '%auth.uid()%' AND coalesce(with_check,'') NOT LIKE '%SELECT auth.uid()%')
          )
      `);
      expect(directCalls.rows).toEqual([{ count: 0 }]);
      expect((await db.query("SELECT id FROM public.check_ins")).rows).toEqual([{ id: 1 }]);
    } finally {
      await db.close();
    }
  });

  it("is a no-op when there are no direct auth.uid policies", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE SCHEMA auth;
        CREATE FUNCTION auth.uid() RETURNS uuid
          LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;
      `);
      await expect(db.exec(await migration())).resolves.toBeUndefined();
    } finally {
      await db.close();
    }
  });
});
