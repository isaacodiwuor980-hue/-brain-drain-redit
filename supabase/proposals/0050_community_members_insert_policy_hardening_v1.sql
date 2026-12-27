-- Proposal only: harden the legacy direct-insert RLS policy on
-- public.community_members via a scoped SECURITY DEFINER predicate so even if
-- browser privileges were ever reviewed, authenticated self-inserts require an
-- active public Circle, default contributor/active membership status, and no
-- active ban — without exposing public.communities or community_member_bans
-- SELECT privileges to browser roles. Direct table privileges remain revoked.
BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

DO $policy$
BEGIN
  IF to_regclass('public.community_members') IS NULL
     OR to_regclass('public.communities') IS NULL THEN
    RETURN;
  END IF;

  IF to_regclass('public.community_member_bans') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION private.can_self_join_public_community_v1(
      p_community_id text,
      p_user_id uuid
    )
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $fn$
      SELECT p_community_id IS NOT NULL
         AND p_user_id IS NOT NULL
         AND p_user_id = (SELECT auth.uid())
         AND EXISTS (
           SELECT 1
           FROM public.communities c
           WHERE c.id = p_community_id
             AND c.is_active = true
             AND c.privacy = 'public'
         )
         AND NOT EXISTS (
           SELECT 1
           FROM public.community_member_bans b
           WHERE b.community_id = p_community_id
             AND b.user_id = p_user_id
             AND b.revoked_at IS NULL
             AND (b.expires_at IS NULL OR b.expires_at > now())
         );
    $fn$;
  ELSE
    CREATE OR REPLACE FUNCTION private.can_self_join_public_community_v1(
      p_community_id text,
      p_user_id uuid
    )
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $fn$
      SELECT p_community_id IS NOT NULL
         AND p_user_id IS NOT NULL
         AND p_user_id = (SELECT auth.uid())
         AND EXISTS (
           SELECT 1
           FROM public.communities c
           WHERE c.id = p_community_id
             AND c.is_active = true
             AND c.privacy = 'public'
         );
    $fn$;
  END IF;

  REVOKE ALL ON FUNCTION private.can_self_join_public_community_v1(text, uuid)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION private.can_self_join_public_community_v1(text, uuid)
    TO authenticated, service_role;

  ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE public.community_members FROM PUBLIC, anon, authenticated;

  DROP POLICY IF EXISTS "users can join communities" ON public.community_members;

  CREATE POLICY "users can join communities"
    ON public.community_members
    FOR INSERT
    TO authenticated
    WITH CHECK (
      (SELECT auth.uid()) = user_id
      AND role = 'contributor'
      AND membership_status = 'active'
      AND (SELECT private.can_self_join_public_community_v1(community_id, user_id))
    );
END
$policy$;

COMMIT;
