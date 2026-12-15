import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: PGlite;
const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE SCHEMA private;
    CREATE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.uid', true), '')::uuid $$;
    CREATE FUNCTION private.is_community_admin(p_community_id text) RETURNS boolean
      LANGUAGE sql STABLE AS $$ SELECT false $$;

    CREATE TABLE public.brains(id text PRIMARY KEY, author_id uuid, is_public boolean NOT NULL DEFAULT false);
    CREATE TABLE public.brain_nodes(id text PRIMARY KEY, brain_id text REFERENCES public.brains(id), body text);
    CREATE TABLE public.experts(id uuid PRIMARY KEY, user_id uuid, credential_status text NOT NULL, is_public boolean NOT NULL DEFAULT false);
    CREATE TABLE public.community_members(community_id text NOT NULL, user_id uuid NOT NULL, PRIMARY KEY(community_id,user_id));
    CREATE TABLE public.missions(id text PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.milestones(id text PRIMARY KEY, mission_id text NOT NULL REFERENCES public.missions(id), note text);
    CREATE TABLE public.personality_tests(id text PRIMARY KEY, user_id uuid NOT NULL, result text);

    ALTER TABLE public.brain_nodes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.experts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.milestones ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.personality_tests ENABLE ROW LEVEL SECURITY;

    GRANT SELECT, INSERT, UPDATE, DELETE ON
      public.brains, public.brain_nodes, public.experts, public.community_members,
      public.missions, public.milestones, public.personality_tests
      TO anon, authenticated;

    INSERT INTO public.brains(id,author_id,is_public) VALUES
      ('owner-brain','00000000-0000-4000-8000-000000000001',false),
      ('public-brain','00000000-0000-4000-8000-000000000002',true),
      ('private-brain','00000000-0000-4000-8000-000000000002',false);
    INSERT INTO public.brain_nodes(id,brain_id,body) VALUES
      ('owner-node','owner-brain','owner original'),
      ('public-node','public-brain','public content'),
      ('private-node','private-brain','private content');

    INSERT INTO public.experts(id,user_id,credential_status,is_public) VALUES
      ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','draft',false),
      ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','verified',true),
      ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','draft',false);

    INSERT INTO public.community_members(community_id,user_id) VALUES
      ('circle-1','00000000-0000-4000-8000-000000000001'),('circle-1','00000000-0000-4000-8000-000000000002');
    INSERT INTO public.missions(id,user_id) VALUES ('owner-mission','00000000-0000-4000-8000-000000000001'),('other-mission','00000000-0000-4000-8000-000000000002');
    INSERT INTO public.milestones(id,mission_id,note) VALUES ('owner-milestone','owner-mission','private');
    INSERT INTO public.personality_tests(id,user_id,result) VALUES
      ('owner-test','00000000-0000-4000-8000-000000000001','owner result'),('other-test','00000000-0000-4000-8000-000000000002','other result');

    CREATE POLICY "authors can write their own brain nodes" ON public.brain_nodes
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.brains b WHERE b.id=brain_nodes.brain_id AND b.author_id=(SELECT auth.uid())))
      WITH CHECK (EXISTS (SELECT 1 FROM public.brains b WHERE b.id=brain_nodes.brain_id AND b.author_id=(SELECT auth.uid())));
    CREATE POLICY "brain nodes readable for readable brains" ON public.brain_nodes
      FOR SELECT TO anon, authenticated
      USING (EXISTS (SELECT 1 FROM public.brains b WHERE b.id=brain_nodes.brain_id AND (b.is_public=true OR b.author_id=(SELECT auth.uid()))));

    CREATE POLICY "experts owner write" ON public.experts
      FOR ALL TO authenticated
      USING (user_id=(SELECT auth.uid()))
      WITH CHECK (user_id=(SELECT auth.uid()));
    CREATE POLICY "experts public read" ON public.experts
      FOR SELECT TO authenticated
      USING (credential_status='verified' OR user_id=(SELECT auth.uid()));

    CREATE POLICY "community admins can remove members" ON public.community_members
      FOR DELETE TO authenticated
      USING (private.is_community_admin(community_id) OR (SELECT auth.uid())=user_id);
    CREATE POLICY "users can leave communities" ON public.community_members
      FOR DELETE TO public
      USING ((SELECT auth.uid())=user_id);

    CREATE POLICY "users can read their own milestones" ON public.milestones
      FOR SELECT TO public
      USING (EXISTS (SELECT 1 FROM public.missions m WHERE m.id=milestones.mission_id AND m.user_id=(SELECT auth.uid())));
    CREATE POLICY "users can write their own milestones" ON public.milestones
      FOR ALL TO public
      USING (EXISTS (SELECT 1 FROM public.missions m WHERE m.id=milestones.mission_id AND m.user_id=(SELECT auth.uid())));

    CREATE POLICY "personality_tests read own" ON public.personality_tests
      FOR SELECT TO authenticated USING ((SELECT auth.uid())=user_id);
    CREATE POLICY "personality_tests write own" ON public.personality_tests
      FOR ALL TO authenticated
      USING ((SELECT auth.uid())=user_id)
      WITH CHECK ((SELECT auth.uid())=user_id);
  `);
  await db.exec(await readFile("supabase/migrations/20261215140000_primary_permissive_policy_cleanup.sql", "utf8"));
});

afterAll(async () => { await db.close(); });

async function asOwner<T>(sql: string, params: unknown[] = []) {
  await db.exec("SET ROLE authenticated");
  try {
    await db.query("SELECT set_config('app.uid',$1,false)", [owner]);
    return await db.query<T>(sql, params);
  } finally {
    await db.exec("RESET ROLE");
    await db.query("SELECT set_config('app.uid','',false)");
  }
}

describe("primary duplicate permissive RLS policy cleanup", () => {
  it("splits owner-write policies and removes only redundant read/delete policies", async () => {
    const rows = await db.query<{ table_name: string; cmd: string; count: number }>(`
      SELECT tablename AS table_name, cmd, count(*)::int AS count
      FROM pg_policies
      WHERE schemaname='public'
        AND tablename IN ('brain_nodes','experts','community_members','milestones','personality_tests')
      GROUP BY tablename,cmd
    `);
    const byKey = new Map(rows.rows.map(row => [row.table_name + ":" + row.cmd,row.count]));
    expect(byKey.get("brain_nodes:SELECT")).toBe(1);
    expect(byKey.get("brain_nodes:INSERT")).toBe(1);
    expect(byKey.get("brain_nodes:UPDATE")).toBe(1);
    expect(byKey.get("brain_nodes:DELETE")).toBe(1);
    expect(byKey.get("experts:SELECT")).toBe(1);
    expect(byKey.get("experts:INSERT")).toBe(1);
    expect(byKey.get("experts:UPDATE")).toBe(1);
    expect(byKey.get("experts:DELETE")).toBe(1);
    expect(byKey.get("community_members:DELETE")).toBe(1);
    expect(byKey.get("milestones:SELECT")).toBe(1);
    expect(byKey.get("milestones:INSERT")).toBe(1);
    expect(byKey.get("milestones:UPDATE")).toBe(1);
    expect(byKey.get("milestones:DELETE")).toBe(1);
    expect(byKey.get("personality_tests:SELECT")).toBe(1);
    expect(byKey.get("personality_tests:INSERT")).toBe(1);
    expect(byKey.get("personality_tests:UPDATE")).toBe(1);
    expect(byKey.get("personality_tests:DELETE")).toBe(1);
  });

  it("preserves Brain reads and owner-only Brain writes", async () => {
    const visible = await asOwner<{id:string}[]>("SELECT id FROM public.brain_nodes ORDER BY id");
    expect(visible.rows.map(row => row.id)).toEqual(["owner-node","public-node"]);
    await asOwner("INSERT INTO public.brain_nodes(id,brain_id,body) VALUES ('new-owner-node','owner-brain','new')");
    await expect(asOwner("INSERT INTO public.brain_nodes(id,brain_id,body) VALUES ('bad-node','private-brain','bad')")).rejects.toThrow();
    await asOwner("UPDATE public.brain_nodes SET body='owner updated' WHERE id='owner-node'");
    await expect(asOwner("UPDATE public.brain_nodes SET brain_id='private-brain' WHERE id='owner-node'")).rejects.toThrow();
    await asOwner("DELETE FROM public.brain_nodes WHERE id='owner-node'");
    const otherRows = await db.query<{id:string}>("SELECT id FROM public.brain_nodes WHERE id='private-node'");
    expect(otherRows.rows).toHaveLength(1);
  });

  it("preserves verified expert directory reads and private draft owner access", async () => {
    const visible = await asOwner<{id:string}[]>("SELECT id FROM public.experts ORDER BY id");
    expect(visible.rows.map(row=>row.id)).toEqual([
      "10000000-0000-4000-8000-000000000001",
      "10000000-0000-4000-8000-000000000002",
    ]);
    await asOwner("UPDATE public.experts SET is_public=true WHERE id='10000000-0000-4000-8000-000000000001'");
    await expect(asOwner("UPDATE public.experts SET user_id=$1 WHERE id='10000000-0000-4000-8000-000000000001'",[other])).rejects.toThrow();
  });

  it("preserves Circle self-removal and blocks removing another member", async () => {
    await asOwner("DELETE FROM public.community_members WHERE community_id='circle-1' AND user_id=$1",[owner]);
    const denied = await asOwner("DELETE FROM public.community_members WHERE community_id='circle-1' AND user_id=$1 RETURNING user_id",[other]);
    expect(denied.rowCount).toBe(0);
    const remaining = await db.query<{user_id:string}>("SELECT user_id FROM public.community_members WHERE community_id='circle-1'");
    expect(remaining.rows).toEqual([{user_id:other}]);
  });

  it("preserves owner-only milestone and personality-test access", async () => {
    const milestones = await asOwner<{id:string}[]>("SELECT id FROM public.milestones");
    expect(milestones.rows).toEqual([{id:"owner-milestone"}]);
    await asOwner("INSERT INTO public.milestones(id,mission_id,note) VALUES ('owner-milestone-2','owner-mission','new')");
    await expect(asOwner("INSERT INTO public.milestones(id,mission_id,note) VALUES ('bad-milestone','other-mission','bad')")).rejects.toThrow();
    const tests = await asOwner<{id:string}[]>("SELECT id FROM public.personality_tests");
    expect(tests.rows).toEqual([{id:"owner-test"}]);
    await asOwner("UPDATE public.personality_tests SET result='updated' WHERE id='owner-test'");
    await expect(asOwner("UPDATE public.personality_tests SET user_id=$1 WHERE id='owner-test'",[other])).rejects.toThrow();
  });
});
