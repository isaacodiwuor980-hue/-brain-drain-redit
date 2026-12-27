import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migration = await readFile("supabase/migrations/0017_consolidate_permissive_policies.sql", "utf8");

describe("permissive RLS policy consolidation", () => {
  it("splits write policies and combines overlapping read policies", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE SCHEMA auth;
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
        CREATE TABLE public.brains(id uuid PRIMARY KEY, author_id uuid, is_public boolean);
        CREATE TABLE public.brain_nodes(id uuid PRIMARY KEY, brain_id uuid);
        CREATE TABLE public.experts(id uuid PRIMARY KEY, user_id uuid, is_public boolean);
        CREATE TABLE public.mentors(id uuid PRIMARY KEY, mentee_user_id uuid, mentor_user_id uuid);
        CREATE TABLE public.missions(id uuid PRIMARY KEY, user_id uuid);
        CREATE TABLE public.milestones(id uuid PRIMARY KEY, mission_id uuid);
        CREATE TABLE public.reactions(id uuid PRIMARY KEY, user_id uuid);
        ALTER TABLE public.brain_nodes ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.experts ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.mentors ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.milestones ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.reactions ENABLE ROW LEVEL SECURITY;

        CREATE POLICY "authors can write their own brain nodes" ON public.brain_nodes
          FOR ALL TO public USING (EXISTS (SELECT 1 FROM public.brains b WHERE b.id = brain_nodes.brain_id AND b.author_id = auth.uid()));
        CREATE POLICY "brain nodes readable for readable brains" ON public.brain_nodes
          FOR SELECT TO public USING (EXISTS (SELECT 1 FROM public.brains b WHERE b.id = brain_nodes.brain_id AND (b.is_public = true OR b.author_id = auth.uid())));
        CREATE POLICY experts_public_read ON public.experts FOR SELECT TO public USING (is_public = true);
        CREATE POLICY experts_self_read_draft ON public.experts FOR SELECT TO public USING (user_id = auth.uid());
        CREATE POLICY mentors_as_mentee_read ON public.mentors FOR SELECT TO public USING (mentee_user_id = auth.uid());
        CREATE POLICY mentors_as_mentor_read ON public.mentors FOR SELECT TO public USING (mentor_user_id = auth.uid());
        CREATE POLICY "users can read their own milestones" ON public.milestones
          FOR SELECT TO public USING (EXISTS (SELECT 1 FROM public.missions m WHERE m.id = milestones.mission_id AND m.user_id = auth.uid()));
        CREATE POLICY "users can write their own milestones" ON public.milestones
          FOR ALL TO public USING (EXISTS (SELECT 1 FROM public.missions m WHERE m.id = milestones.mission_id AND m.user_id = auth.uid()));
        CREATE POLICY "reactions are readable by everyone" ON public.reactions FOR SELECT TO public USING (true);
        CREATE POLICY "users can manage their own reactions" ON public.reactions FOR ALL TO public USING (auth.uid() = user_id);
      `);
      await db.exec(migration);
      const policies = await db.query<{ tablename: string; cmd: string; count: number }>(`
        SELECT tablename, cmd, count(*)::int AS count
        FROM pg_policies
        WHERE schemaname='public'
          AND tablename IN ('brain_nodes','experts','mentors','milestones','reactions')
        GROUP BY tablename, cmd
      `);
      const byKey = new Map(policies.rows.map((row) => [`${row.tablename}:${row.cmd}`, row.count]));
      expect(byKey.get("brain_nodes:SELECT")).toBe(1);
      expect(byKey.get("brain_nodes:INSERT")).toBe(1);
      expect(byKey.get("brain_nodes:UPDATE")).toBe(1);
      expect(byKey.get("brain_nodes:DELETE")).toBe(1);
      expect(byKey.get("experts:SELECT")).toBe(1);
      expect(byKey.get("mentors:SELECT")).toBe(1);
      expect(byKey.get("milestones:SELECT")).toBe(1);
      expect(byKey.get("milestones:INSERT")).toBe(1);
      expect(byKey.get("milestones:UPDATE")).toBe(1);
      expect(byKey.get("milestones:DELETE")).toBe(1);
      expect(byKey.get("reactions:SELECT")).toBe(1);
      expect(byKey.get("reactions:INSERT")).toBe(1);
      expect(byKey.get("reactions:UPDATE")).toBe(1);
      expect(byKey.get("reactions:DELETE")).toBe(1);
      expect(policies.rows.some((row) => row.cmd === "ALL")).toBe(false);
    } finally {
      await db.close();
    }
  });
});
