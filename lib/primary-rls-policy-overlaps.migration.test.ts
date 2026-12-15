import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  "supabase/migrations/20261215140000_consolidate_primary_rls_policy_overlaps_v1.sql",
  "utf8",
);

describe("primary permissive RLS overlap hardening", () => {
  it("splits broad owner-write policies without changing read or ownership predicates", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE SCHEMA auth;
        CREATE SCHEMA private;
        CREATE FUNCTION auth.uid() RETURNS uuid
          LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
        CREATE FUNCTION private.is_community_admin(text) RETURNS boolean
          LANGUAGE sql STABLE AS $$ SELECT false $$;

        CREATE TABLE public.brains (
          id text PRIMARY KEY,
          author_id uuid,
          is_public boolean NOT NULL DEFAULT false
        );
        CREATE TABLE public.brain_nodes (id text PRIMARY KEY, brain_id text);
        CREATE TABLE public.community_members (community_id text, user_id uuid);
        CREATE TABLE public.experts (id uuid PRIMARY KEY, user_id uuid, credential_status text);
        CREATE TABLE public.missions (id text PRIMARY KEY, user_id uuid);
        CREATE TABLE public.milestones (id text PRIMARY KEY, mission_id text);
        CREATE TABLE public.personality_tests (id uuid PRIMARY KEY, user_id uuid);

        ALTER TABLE public.brain_nodes ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.experts ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.milestones ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.personality_tests ENABLE ROW LEVEL SECURITY;

        CREATE POLICY "authors can write their own brain nodes" ON public.brain_nodes
          FOR ALL TO authenticated
          USING (EXISTS (SELECT 1 FROM public.brains b WHERE b.id=brain_nodes.brain_id AND b.author_id=auth.uid()))
          WITH CHECK (EXISTS (SELECT 1 FROM public.brains b WHERE b.id=brain_nodes.brain_id AND b.author_id=auth.uid()));
        CREATE POLICY "brain nodes readable for readable brains" ON public.brain_nodes
          FOR SELECT TO anon, authenticated
          USING (EXISTS (SELECT 1 FROM public.brains b WHERE b.id=brain_nodes.brain_id AND (b.is_public OR b.author_id=auth.uid())));

        CREATE POLICY "community admins can remove members" ON public.community_members
          FOR DELETE TO authenticated
          USING (private.is_community_admin(community_id) OR auth.uid()=user_id);
        CREATE POLICY "users can leave communities" ON public.community_members
          FOR DELETE TO public USING (auth.uid()=user_id);

        CREATE POLICY "experts owner write" ON public.experts
          FOR ALL TO authenticated USING (user_id=auth.uid()) WITH CHECK (user_id=auth.uid());
        CREATE POLICY "experts public read" ON public.experts
          FOR SELECT TO authenticated USING (credential_status='verified' OR user_id=auth.uid());

        CREATE POLICY "users can read their own milestones" ON public.milestones
          FOR SELECT TO public
          USING (EXISTS (SELECT 1 FROM public.missions m WHERE m.id=milestones.mission_id AND m.user_id=auth.uid()));
        CREATE POLICY "users can write their own milestones" ON public.milestones
          FOR ALL TO public
          USING (EXISTS (SELECT 1 FROM public.missions m WHERE m.id=milestones.mission_id AND m.user_id=auth.uid()))
          WITH CHECK (EXISTS (SELECT 1 FROM public.missions m WHERE m.id=milestones.mission_id AND m.user_id=auth.uid()));

        CREATE POLICY "personality_tests read own" ON public.personality_tests
          FOR SELECT TO authenticated USING (auth.uid()=user_id);
        CREATE POLICY "personality_tests write own" ON public.personality_tests
          FOR ALL TO authenticated USING (auth.uid()=user_id) WITH CHECK (auth.uid()=user_id);
      `);

      await db.exec(migration);
      // Applying the migration twice must not add or broaden policies.
      await db.exec(migration);

      const result = await db.query<{ tablename: string; cmd: string; count: number }>(`
        SELECT tablename, cmd, count(*)::integer AS count
        FROM pg_policies
        WHERE schemaname='public'
          AND tablename IN ('brain_nodes','community_members','experts','milestones','personality_tests')
        GROUP BY tablename,cmd
      `);
      const byKey = new Map(result.rows.map(row => [`${row.tablename}:${row.cmd}`, row.count]));

      for (const table of ['brain_nodes','experts','milestones','personality_tests']) {
        expect(byKey.get(`${table}:ALL`) ?? 0).toBe(0);
        expect(byKey.get(`${table}:SELECT`)).toBe(1);
        expect(byKey.get(`${table}:INSERT`)).toBe(1);
        expect(byKey.get(`${table}:UPDATE`)).toBe(1);
        expect(byKey.get(`${table}:DELETE`)).toBe(1);
      }
      expect(byKey.get("community_members:DELETE")).toBe(1);
      expect(byKey.get("community_members:ALL") ?? 0).toBe(0);

      const exact = await db.query<{ tablename: string; policyname: string; roles: string[] }>(`
        SELECT tablename, policyname, roles
        FROM pg_policies
        WHERE schemaname='public'
          AND policyname LIKE 'rls_v2_%'
        ORDER BY tablename,policyname
      `);
      expect(exact.rows).toHaveLength(13);
      expect(exact.rows.filter(row => row.tablename === 'community_members')[0].roles).toEqual(['authenticated']);
      expect(exact.rows.filter(row => row.tablename === 'milestones').every(row => row.roles.includes('public'))).toBe(true);
    } finally {
      await db.close();
    }
  });
});
