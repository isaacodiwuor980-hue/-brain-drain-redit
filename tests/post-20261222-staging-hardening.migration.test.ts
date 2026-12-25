import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const proposal0049 = await readFile(
  "supabase/proposals/0049_post_20261222_fk_indexes_v1.sql",
  "utf8",
);
const proposal0050 = await readFile(
  "supabase/proposals/0050_community_members_insert_policy_hardening_v1.sql",
  "utf8",
);

describe("Post-2026-12-22 staging FK indexes & community_members RLS hardening proposals", () => {
  it("adds all 12 missing FK indexes cleanly and is safe to replay", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE public.comment_vote_operations (comment_id text);
        CREATE TABLE public.comment_vote_revisions (comment_id text);
        CREATE TABLE public.comment_votes (user_id uuid);
        CREATE TABLE public.community_admin_assignments (assigned_by uuid, revoked_by uuid, user_id uuid);
        CREATE TABLE public.community_admin_audit (actor_id uuid, target_user_id uuid);
        CREATE TABLE public.community_admin_qualifications (user_id uuid, verified_by uuid);
        CREATE TABLE public.community_member_bans (revoked_by uuid);
        CREATE TABLE public.mutual_handshakes (initiated_by uuid);
      `);
      await db.exec(proposal0049);
      await db.exec(proposal0049);

      const result = await db.query<{ indexname: string }>(`
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname LIKE 'idx_%_fk'
        ORDER BY indexname
      `);
      expect(result.rows).toHaveLength(12);
      expect(new Set(result.rows.map((r) => r.indexname)).size).toBe(12);
    } finally {
      await db.close();
    }
  }, 30_000);

  it("hardens community_members INSERT policy against private/banned/escalated inserts while keeping zero browser grants", async () => {
    const db = new PGlite();
    const u1 = "00000000-0000-4000-8000-000000000001";
    const u2 = "00000000-0000-4000-8000-000000000002";
    const u3 = "00000000-0000-4000-8000-000000000003";
    try {
      await db.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        CREATE SCHEMA auth;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
        CREATE TABLE auth.users (id uuid PRIMARY KEY);
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
        $$;
        CREATE TABLE public.communities (
          id text PRIMARY KEY,
          name text NOT NULL,
          description text NOT NULL DEFAULT '',
          tags text[] NOT NULL DEFAULT '{}'::text[],
          privacy text NOT NULL DEFAULT 'public',
          charter_mission text,
          charter_scope text,
          member_count integer NOT NULL DEFAULT 0,
          is_active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.community_members (
          community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
          user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
          role text NOT NULL DEFAULT 'contributor',
          membership_status text NOT NULL DEFAULT 'active',
          joined_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (community_id, user_id)
        );
        CREATE POLICY "users can join communities"
          ON public.community_members FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
        INSERT INTO auth.users(id) VALUES ('${u1}'), ('${u2}'), ('${u3}');
        INSERT INTO public.communities(id, name, privacy, is_active) VALUES
          ('pub-circle', 'Public', 'public', true),
          ('priv-circle', 'Private', 'private', true),
          ('inactive-circle', 'Inactive', 'public', false);
        INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES
          ('pub-circle', '${u1}', 'steward', 'active'),
          ('pub-circle', '${u2}', 'contributor', 'active');
      `);

      await db.exec(
        await readFile("supabase/migrations/20261221140000_circle_settings_rpc_v1.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/20261221150000_circle_admin_governance_v1.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/20261222180000_circle_member_lifecycle_v1.sql", "utf8"),
      );
      await db.exec(proposal0050);
      await db.exec(proposal0050);

      // Zero browser grants remain after 0050.
      const grants = await db.query<{ c: number }>(`
        SELECT count(*)::int AS c
        FROM information_schema.role_table_grants
        WHERE table_schema = 'public'
          AND table_name = 'community_members'
          AND grantee IN ('PUBLIC', 'anon', 'authenticated')
      `);
      expect(grants.rows[0].c).toBe(0);

      // Confirm helper refuses cross-user probing even when invoked directly.
      await db.exec("BEGIN;");
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '${u3}', true);`);
      const probeOther = await db.query<{ allowed: boolean }>(
        "SELECT private.can_self_join_public_community_v1($1, $2) AS allowed",
        ["pub-circle", u2],
      );
      expect(probeOther.rows[0].allowed).toBe(false);
      await db.exec("ROLLBACK;");

      // Place an active ban on u2 in pub-circle.
      const banResult = await db.query<{ banned: boolean }>(
        "SELECT public.ban_community_member_v1($1, $2, $3, 'spam', NULL, $4) AS banned",
        ["pub-circle", u1, u2, "40000000-0000-4000-8000-000000000001"],
      );
      expect(banResult.rows[0].banned).toBe(true);

      // Even if INSERT were temporarily granted in-test, RLS blocks banned/private/inactive/escalated inserts
      // without granting any SELECT access on communities or community_member_bans.
      await db.exec("GRANT INSERT ON TABLE public.community_members TO authenticated;");
      const runAsAuthenticated = async (sub: string, sql: string) => {
        await db.transaction(async (tx) => {
          await tx.exec("SET LOCAL ROLE authenticated;");
          await tx.exec(`SELECT set_config('request.jwt.claim.sub', '${sub}', true);`);
          await tx.exec(sql);
          await tx.rollback();
        });
      };

      await expect(
        runAsAuthenticated(
          u2,
          `INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES ('pub-circle', '${u2}', 'contributor', 'active')`,
        ),
      ).rejects.toThrow(/row-level security policy/);

      await expect(
        runAsAuthenticated(
          u3,
          `INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES ('priv-circle', '${u3}', 'contributor', 'active')`,
        ),
      ).rejects.toThrow(/row-level security policy/);

      await expect(
        runAsAuthenticated(
          u3,
          `INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES ('inactive-circle', '${u3}', 'contributor', 'active')`,
        ),
      ).rejects.toThrow(/row-level security policy/);

      await expect(
        runAsAuthenticated(
          u3,
          `INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES ('pub-circle', '${u3}', 'steward', 'active')`,
        ),
      ).rejects.toThrow(/row-level security policy/);

      await runAsAuthenticated(
        u3,
        `INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES ('pub-circle', '${u3}', 'contributor', 'active')`,
      );
    } finally {
      await db.close();
    }
  }, 30_000);
});
