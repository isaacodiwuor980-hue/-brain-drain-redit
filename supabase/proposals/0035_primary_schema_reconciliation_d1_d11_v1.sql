-- PROPOSAL ONLY — NOT A DEPLOYABLE MIGRATION UNTIL AN ISOLATED PRIMARY RESTORE PASSES.
--
-- Reconciles the observed live Primary Supabase schema (`reemwkxwtchqsjjmtjuh`,
-- 2026-12-22) across structural/security divergences D5, D6, D7, D10, and D11 so
-- the canonical pending repository migrations (0041..0066, 20261213133000..
-- 20261222190000, central_content_authorization_v1, 0032, 0049, 0050) apply cleanly without
-- trigger/constraint crashes or data loss.
--
-- Invariants enforced:
--   * Never alters connected projects automatically (lives under supabase/proposals/).
--   * Fail-closed preflights abort immediately if unmapped text rows exist in
--     public.user_follows, if habits contain NULL author_id or invalid dates,
--     or if any unexpected private.* RLS dependency remains.
--   * Preserves all existing posts, comments, reactions, communities, and profiles.
--   * Keeps every server_feature_flags entry disabled (`false`).
--   * Revokes all PUBLIC/anon/authenticated privileges across modified objects and
--     schema private.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

-- ---------------------------------------------------------------------------
-- 1. Fail-closed preflight checks
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_missing text[] := ARRAY[]::text[];
  v_table text;
  v_habits_null_author bigint;
  v_habits_bad_log bigint;
  v_bad_tags bigint;
  v_user_follows_rows bigint;
  v_col_type text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'posts',
    'comments',
    'reactions',
    'communities',
    'community_members',
    'habits',
    'user_follows',
    'reports',
    'profiles',
    'server_feature_flags'
  ] LOOP
    IF to_regclass(format('public.%I', v_table)) IS NULL THEN
      v_missing := array_append(v_missing, v_table);
    END IF;
  END LOOP;

  IF array_length(v_missing, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Primary reconciliation preflight failed: missing tables %',
      array_to_string(v_missing, ', ');
  END IF;

  SELECT count(*) INTO v_habits_null_author
    FROM public.habits
   WHERE author_id IS NULL;
  IF v_habits_null_author > 0 THEN
    RAISE EXCEPTION 'Primary reconciliation preflight failed: % habit rows have NULL author_id',
      v_habits_null_author;
  END IF;

  SELECT data_type INTO v_col_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'habits'
     AND column_name = 'completion_log';

  IF v_col_type = 'jsonb' THEN
    SELECT count(*) INTO v_habits_bad_log
      FROM public.habits
     WHERE jsonb_typeof(completion_log) IS DISTINCT FROM 'array'
        OR jsonb_array_length(completion_log) > 3660
        OR EXISTS (
          SELECT 1
            FROM jsonb_array_elements(completion_log) AS elem
           WHERE jsonb_typeof(elem) IS DISTINCT FROM 'string'
              OR (elem #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        );
    IF v_habits_bad_log > 0 THEN
      RAISE EXCEPTION 'Primary reconciliation preflight failed: % habit rows have invalid completion_log dates',
        v_habits_bad_log;
    END IF;
  END IF;

  SELECT count(*) INTO v_bad_tags
    FROM public.communities
   WHERE cardinality(tags) > 30
      OR array_position(tags, NULL) IS NOT NULL;
  IF v_bad_tags > 0 THEN
    RAISE EXCEPTION 'Primary reconciliation preflight failed: % community rows exceed 30 tags or contain NULL tags',
      v_bad_tags;
  END IF;

  SELECT data_type INTO v_col_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'user_follows'
     AND column_name = 'follower_id';
  IF v_col_type = 'text' THEN
    EXECUTE 'SELECT count(*) FROM public.user_follows' INTO v_user_follows_rows;
    IF v_user_follows_rows <> 0 THEN
      RAISE EXCEPTION 'Primary reconciliation preflight failed: legacy user_follows has % rows; manual identity reconciliation required',
        v_user_follows_rows;
    END IF;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 2. D10 — Drop legacy private.* RLS policies and seal schema private
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "authenticated users can create communities" ON public.communities;
DROP POLICY IF EXISTS "community admins can update their community" ON public.communities;
DROP POLICY IF EXISTS "community owners can delete their community" ON public.communities;
DROP POLICY IF EXISTS "community admins can manage members" ON public.community_members;
DROP POLICY IF EXISTS rls_v2_community_members_delete_admin_or_self ON public.community_members;
DROP POLICY IF EXISTS "users can join public communities" ON public.community_members;
DROP POLICY IF EXISTS "moderators can triage reports" ON public.reports;
DROP POLICY IF EXISTS "users can file reports" ON public.reports;
DROP POLICY IF EXISTS "users can see their own reports" ON public.reports;
DROP POLICY IF EXISTS "user_follows follower delete" ON public.user_follows;
DROP POLICY IF EXISTS "user_follows follower insert" ON public.user_follows;
DROP POLICY IF EXISTS "user_follows participant read" ON public.user_follows;

DO $verify_no_private_policy_refs$
DECLARE
  v_remaining text;
BEGIN
  SELECT string_agg(format('%s.%s:%s', schemaname, tablename, policyname), ', ')
    INTO v_remaining
    FROM pg_policies
   WHERE schemaname IN ('public', 'storage')
     AND (coalesce(qual, '') ILIKE '%private.%' OR coalesce(with_check, '') ILIKE '%private.%')
     AND NOT (
       (
         schemaname = 'public'
         AND tablename = 'community_members'
         AND policyname = 'users can join communities'
         AND coalesce(with_check, '') LIKE '%private.can_self_join_public_community_v1%'
       )
       OR (
         schemaname = 'public'
         AND tablename IN ('conversation_participants', 'messages')
         AND (
           coalesce(qual, '') LIKE '%private.is_current_user_conversation_participant%'
           OR coalesce(with_check, '') LIKE '%private.is_current_user_conversation_participant%'
         )
       )
     );

  IF v_remaining IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot revoke schema private: remaining policies still reference private.* (%)',
      v_remaining;
  END IF;
END
$verify_no_private_policy_refs$;

REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, anon, authenticated;
DO $revoke_private_helpers$
BEGIN
  IF to_regprocedure('private.is_community_admin(text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION private.is_community_admin(text) FROM PUBLIC, anon, authenticated';
  END IF;
  IF to_regprocedure('private.is_moderator()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION private.is_moderator() FROM PUBLIC, anon, authenticated';
  END IF;
  -- Preserve authenticated EXECUTE on the two reviewed RLS policy helper predicates
  -- while keeping schema private USAGE and PUBLIC/anon EXECUTE revoked.
  IF to_regprocedure('private.can_self_join_public_community_v1(text,uuid)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION private.can_self_join_public_community_v1(text, uuid) TO authenticated, service_role';
  END IF;
  IF to_regprocedure('private.is_current_user_conversation_participant(text)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION private.is_current_user_conversation_participant(text) TO authenticated, service_role';
  END IF;
END
$revoke_private_helpers$;

-- ---------------------------------------------------------------------------
-- 3. D5 — Reconcile communities + community_members + legacy Circle triggers
-- ---------------------------------------------------------------------------
-- Primary has legacy trigger on_community_created -> handle_new_community()
-- inserting role='owner' AFTER INSERT on communities, which conflicts with
-- create_community_v1() inserting 'steward'. Drop that trigger first.
DROP TRIGGER IF EXISTS on_community_created ON public.communities;
DO $revoke_legacy_community_trigger_fn$
BEGIN
  IF to_regprocedure('public.handle_new_community()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.handle_new_community() FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END
$revoke_legacy_community_trigger_fn$;

DO $reconcile_communities_columns$
DECLARE
  v_had_privacy boolean;
  v_has_is_private boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'communities' AND column_name = 'privacy'
  ) INTO v_had_privacy;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'communities' AND column_name = 'is_private'
  ) INTO v_has_is_private;

  ALTER TABLE public.communities
    ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS privacy text NOT NULL DEFAULT 'public',
    ADD COLUMN IF NOT EXISTS category text,
    ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[],
    ADD COLUMN IF NOT EXISTS language text,
    ADD COLUMN IF NOT EXISTS location text,
    ADD COLUMN IF NOT EXISTS allow_mature boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS cover_image text,
    ADD COLUMN IF NOT EXISTS charter_mission text,
    ADD COLUMN IF NOT EXISTS charter_scope text,
    ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

  IF NOT v_had_privacy AND v_has_is_private THEN
    EXECUTE $backfill_privacy$
      UPDATE public.communities
         SET privacy = CASE WHEN is_private IS TRUE THEN 'restricted' ELSE 'public' END
    $backfill_privacy$;
  END IF;
END
$reconcile_communities_columns$;

DO $communities_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.communities'::regclass AND conname = 'communities_privacy_check'
  ) THEN
    ALTER TABLE public.communities
      ADD CONSTRAINT communities_privacy_check
      CHECK (privacy IN ('public', 'restricted', 'private'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.communities'::regclass AND conname = 'communities_tags_limit'
  ) THEN
    ALTER TABLE public.communities
      ADD CONSTRAINT communities_tags_limit
      CHECK (cardinality(tags) <= 30);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.communities'::regclass AND conname = 'communities_tags_no_nulls'
  ) THEN
    ALTER TABLE public.communities
      ADD CONSTRAINT communities_tags_no_nulls
      CHECK (array_position(tags, NULL) IS NULL);
  END IF;
END
$communities_constraints$;

ALTER TABLE public.community_members
  ADD COLUMN IF NOT EXISTS membership_status text NOT NULL DEFAULT 'active';

DO $community_members_reconcile$
DECLARE
  v_role_check_def text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.community_members'::regclass
       AND conname = 'community_membership_status_check'
  ) THEN
    ALTER TABLE public.community_members
      ADD CONSTRAINT community_membership_status_check
      CHECK (membership_status IN ('active', 'pending'));
  END IF;

  SELECT pg_get_constraintdef(oid, true)
    INTO v_role_check_def
    FROM pg_constraint
   WHERE conrelid = 'public.community_members'::regclass
     AND conname = 'community_members_role_check';

  IF v_role_check_def IS NOT NULL AND (
    v_role_check_def ILIKE '%owner%'
    OR v_role_check_def ILIKE '%member%'
  ) THEN
    ALTER TABLE public.community_members
      DROP CONSTRAINT community_members_role_check;
  END IF;

  UPDATE public.community_members
     SET role = CASE role
       WHEN 'owner' THEN 'steward'
       WHEN 'admin' THEN 'curator'
       WHEN 'moderator' THEN 'curator'
       WHEN 'member' THEN 'contributor'
       ELSE role
     END
   WHERE role IN ('owner', 'admin', 'moderator', 'member');

  ALTER TABLE public.community_members
    ALTER COLUMN role SET DEFAULT 'contributor';

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.community_members'::regclass
       AND conname = 'community_members_role_check'
  ) THEN
    ALTER TABLE public.community_members
      ADD CONSTRAINT community_members_role_check
      CHECK (role IN ('steward', 'curator', 'contributor', 'observer'));
  END IF;
END
$community_members_reconcile$;

-- Replace legacy sync_community_member_count() so pending requests are excluded.
CREATE OR REPLACE FUNCTION public.sync_community_member_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target text;
BEGIN
  target := CASE WHEN tg_op = 'DELETE' THEN OLD.community_id ELSE NEW.community_id END;
  UPDATE public.communities c
     SET member_count = (
       SELECT count(*)::integer
         FROM public.community_members m
        WHERE m.community_id = target
          AND m.membership_status = 'active'
     )
   WHERE c.id = target;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_community_member_count() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_community_member_count() TO service_role;

UPDATE public.communities c
   SET member_count = (
     SELECT count(*)::integer
       FROM public.community_members m
      WHERE m.community_id = c.id
        AND m.membership_status = 'active'
   );

CREATE INDEX IF NOT EXISTS communities_public_discovery_idx
  ON public.communities (is_active, member_count DESC, created_at DESC)
  WHERE privacy = 'public';
CREATE INDEX IF NOT EXISTS community_members_user_status_idx
  ON public.community_members (user_id, membership_status, community_id);

ALTER TABLE public.communities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.communities FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.community_members FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.communities TO service_role;
GRANT ALL ON TABLE public.community_members TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_communities_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.create_community_v1(
  p_community_id text,
  p_user_id uuid,
  p_name text,
  p_description text,
  p_icon text,
  p_image text,
  p_weekly_goal text,
  p_privacy text,
  p_category text,
  p_tags text[],
  p_language text,
  p_location text,
  p_allow_mature boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  created public.communities%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_user_id IS NULL
     OR p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 3 AND 60
     OR p_description IS NULL OR length(p_description) > 2000
     OR p_privacy NOT IN ('public', 'restricted')
     OR p_tags IS NULL OR cardinality(p_tags) > 30
     OR array_position(p_tags, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_tags) AS tag WHERE length(btrim(tag)) NOT BETWEEN 1 AND 40)
     OR (p_icon IS NOT NULL AND length(p_icon) > 60)
     OR (p_image IS NOT NULL AND length(p_image) > 2000)
     OR (p_weekly_goal IS NOT NULL AND length(p_weekly_goal) > 160)
     OR (p_category IS NOT NULL AND length(p_category) > 80)
     OR (p_language IS NOT NULL AND length(p_language) > 24)
     OR (p_location IS NOT NULL AND length(p_location) > 160)
  THEN
    RAISE EXCEPTION 'Invalid Circle data' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.communities (
    id, name, description, icon, image, weekly_goal, member_count,
    created_by, privacy, category, tags, language, location,
    allow_mature, is_active, created_at
  )
  VALUES (
    p_community_id, btrim(p_name), btrim(p_description), p_icon, p_image,
    p_weekly_goal, 1, p_user_id, p_privacy, p_category, p_tags,
    p_language, p_location, coalesce(p_allow_mature, false), true, now()
  )
  RETURNING * INTO created;

  INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
  VALUES (p_community_id, p_user_id, 'steward', 'active', now());

  RETURN to_jsonb(created);
END;
$func$;

CREATE OR REPLACE FUNCTION public.join_community_v1(
  p_community_id text,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  circle public.communities%ROWTYPE;
  current_status text;
  next_status text;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$' OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle membership request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO circle FROM public.communities WHERE id = p_community_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  SELECT membership_status INTO current_status
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id;
  IF FOUND THEN RETURN current_status; END IF;
  IF circle.privacy = 'private' THEN RETURN 'invite_required'; END IF;
  next_status := CASE WHEN circle.privacy = 'restricted' THEN 'pending' ELSE 'active' END;

  INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
  VALUES (p_community_id, p_user_id, 'contributor', next_status, now())
  ON CONFLICT (community_id, user_id) DO NOTHING;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  SELECT membership_status INTO current_status
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id;
  RETURN coalesce(current_status, next_status);
END;
$func$;

CREATE OR REPLACE FUNCTION public.leave_community_v1(
  p_community_id text,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  member_role text;
  active_stewards integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$' OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle membership request' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  SELECT role INTO member_role FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_member'; END IF;

  IF member_role = 'steward' THEN
    SELECT count(*) INTO active_stewards FROM public.community_members
    WHERE community_id = p_community_id AND role = 'steward' AND membership_status = 'active';
    IF active_stewards <= 1 THEN RETURN 'steward_transfer_required'; END IF;
  END IF;

  DELETE FROM public.community_members WHERE community_id = p_community_id AND user_id = p_user_id;
  UPDATE public.communities SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  ) WHERE id = p_community_id;
  RETURN 'left';
END;
$func$;

CREATE OR REPLACE FUNCTION public.approve_community_member_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  actor_role text;
  changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle approval request' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT role INTO actor_role FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active';
  IF actor_role IS NULL OR actor_role NOT IN ('steward', 'curator') THEN RETURN false; END IF;

  UPDATE public.community_members SET membership_status = 'active', joined_at = now()
  WHERE community_id = p_community_id AND user_id = p_member_id AND membership_status = 'pending';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed = 1 THEN
    UPDATE public.communities SET member_count = (
      SELECT count(*)::integer FROM public.community_members
      WHERE community_id = p_community_id AND membership_status = 'active'
    ) WHERE id = p_community_id;
  END IF;
  RETURN changed = 1;
END;
$func$;

CREATE OR REPLACE FUNCTION public.set_community_member_role_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid,
  p_role text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  actor_role text;
  changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL
     OR p_role NOT IN ('curator', 'contributor', 'observer') THEN
    RAISE EXCEPTION 'Invalid Circle role change' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT role INTO actor_role FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active';
  IF actor_role IS DISTINCT FROM 'steward' THEN RETURN false; END IF;

  UPDATE public.community_members SET role = p_role
  WHERE community_id = p_community_id AND user_id = p_member_id
    AND membership_status = 'active' AND role <> 'steward';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$func$;

CREATE OR REPLACE FUNCTION public.transfer_community_stewardship_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  actor_role text;
  target_exists boolean;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL OR p_actor_id = p_member_id THEN
    RAISE EXCEPTION 'Invalid Circle stewardship transfer' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT role INTO actor_role FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active';
  IF actor_role IS DISTINCT FROM 'steward' THEN RETURN false; END IF;
  SELECT true INTO target_exists FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_member_id AND membership_status = 'active';
  IF target_exists IS DISTINCT FROM true THEN RETURN false; END IF;

  UPDATE public.community_members SET role = 'contributor'
  WHERE community_id = p_community_id AND user_id = p_actor_id;
  UPDATE public.community_members SET role = 'steward'
  WHERE community_id = p_community_id AND user_id = p_member_id;
  UPDATE public.communities SET created_by = p_member_id
  WHERE id = p_community_id;
  RETURN true;
END;
$func$;

CREATE OR REPLACE FUNCTION public.update_community_charter_v1(
  p_community_id text,
  p_actor_id uuid,
  p_mission text,
  p_scope text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  actor_role text;
  changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR p_mission IS NULL OR length(btrim(p_mission)) NOT BETWEEN 1 AND 240
     OR p_scope IS NULL OR length(btrim(p_scope)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'Invalid Circle charter' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT role INTO actor_role FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active';
  IF actor_role IS DISTINCT FROM 'steward' THEN RETURN false; END IF;

  UPDATE public.communities SET charter_mission = btrim(p_mission), charter_scope = btrim(p_scope)
  WHERE id = p_community_id;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$func$;

REVOKE ALL ON FUNCTION public.create_community_v1(text,uuid,text,text,text,text,text,text,text,text[],text,text,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.join_community_v1(text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.leave_community_v1(text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_community_member_v1(text,uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_community_member_role_v1(text,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transfer_community_stewardship_v1(text,uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_community_charter_v1(text,uuid,text,text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_v1(text,uuid,text,text,text,text,text,text,text,text[],text,text,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_community_v1(text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.leave_community_v1(text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_community_member_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_member_role_v1(text,uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_community_stewardship_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_community_charter_v1(text,uuid,text,text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. D6 — Reconcile legacy text user_follows -> UUID-native user_follows
-- ---------------------------------------------------------------------------
DO $reconcile_user_follows$
DECLARE
  v_table oid;
  v_follower_type oid;
  v_followee_type oid;
  v_following_type oid;
  v_rows bigint;
BEGIN
  v_table := to_regclass('public.user_follows');
  IF v_table IS NULL THEN
    RETURN;
  END IF;

  SELECT atttypid INTO v_follower_type
    FROM pg_attribute WHERE attrelid = v_table AND attname = 'follower_id'
      AND attnum > 0 AND NOT attisdropped;
  SELECT atttypid INTO v_followee_type
    FROM pg_attribute WHERE attrelid = v_table AND attname = 'followee_id'
      AND attnum > 0 AND NOT attisdropped;
  SELECT atttypid INTO v_following_type
    FROM pg_attribute WHERE attrelid = v_table AND attname = 'following_id'
      AND attnum > 0 AND NOT attisdropped;

  IF v_follower_type = 'uuid'::regtype AND v_following_type = 'uuid'::regtype THEN
    RETURN;
  END IF;

  IF v_follower_type IS DISTINCT FROM 'text'::regtype
     OR v_followee_type IS DISTINCT FROM 'text'::regtype
     OR v_following_type IS NOT NULL THEN
    RAISE EXCEPTION 'Follow graph preflight failed: unexpected existing user_follows schema';
  END IF;

  EXECUTE 'SELECT count(*) FROM public.user_follows' INTO v_rows;
  IF v_rows <> 0 THEN
    RAISE EXCEPTION 'Follow graph preflight failed: legacy user_follows contains % rows', v_rows;
  END IF;

  IF to_regclass('private.user_follows_text_archive_20261222') IS NOT NULL THEN
    RAISE EXCEPTION 'Follow graph preflight failed: archive destination private.user_follows_text_archive_20261222 already exists';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE confrelid = v_table AND conrelid <> v_table AND contype = 'f'
  ) OR EXISTS (
    SELECT 1 FROM pg_depend
     WHERE refclassid = 'pg_class'::regclass
       AND refobjid = v_table
       AND classid = 'pg_rewrite'::regclass
  ) OR EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = v_table AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Follow graph preflight failed: legacy table has dependent objects';
  END IF;

  EXECUTE 'REVOKE ALL ON TABLE public.user_follows FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'ALTER TABLE public.user_follows SET SCHEMA private';
  EXECUTE 'ALTER TABLE private.user_follows RENAME TO user_follows_text_archive_20261222';
  EXECUTE 'REVOKE ALL ON TABLE private.user_follows_text_archive_20261222 FROM PUBLIC, anon, authenticated, service_role';
END
$reconcile_user_follows$;

CREATE TABLE IF NOT EXISTS public.user_follows (
  follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  following_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, following_id),
  CONSTRAINT user_follows_no_self CHECK (follower_id <> following_id)
);

CREATE INDEX IF NOT EXISTS user_follows_following_idx
  ON public.user_follows(following_id, follower_id);

ALTER TABLE public.user_follows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_follows
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.user_follows TO service_role;

CREATE OR REPLACE FUNCTION public.set_user_follow_v1(
  p_follower_id uuid,
  p_following_id uuid,
  p_follow boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_exists boolean;
BEGIN
  IF p_follower_id IS NULL OR p_following_id IS NULL OR p_follow IS NULL
     OR p_follower_id = p_following_id THEN
    RAISE EXCEPTION 'Invalid follow request' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_follower_id::text || ':' || p_following_id::text, 0)
  );

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_follower_id)
     OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_following_id) THEN
    RAISE EXCEPTION 'Follow account unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF p_follow THEN
    INSERT INTO public.user_follows(follower_id, following_id)
      VALUES (p_follower_id, p_following_id)
      ON CONFLICT (follower_id, following_id) DO NOTHING;
  ELSE
    DELETE FROM public.user_follows
      WHERE follower_id = p_follower_id
        AND following_id = p_following_id;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = p_follower_id
       AND following_id = p_following_id
  ) INTO v_exists;

  RETURN jsonb_build_object(
    'followerId', p_follower_id,
    'followingId', p_following_id,
    'isFollowing', v_exists
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_follow_v1(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_user_follow_v1(uuid, uuid, boolean)
  TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('following_feed_v1', false)
ON CONFLICT (name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. D7 — Reconcile habits (completion_log jsonb -> text[], author_id NOT NULL)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_valid_habit_completion_log(p_dates text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $func$
  SELECT cardinality(p_dates) <= 3660
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(p_dates) AS completion_date
        WHERE completion_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     );
$func$;

REVOKE ALL ON FUNCTION public.is_valid_habit_completion_log(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_valid_habit_completion_log(text[]) TO service_role;

DO $reconcile_habits$
DECLARE
  v_col_type text;
  v_author_fk_del char;
BEGIN
  SELECT data_type INTO v_col_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'habits'
     AND column_name = 'completion_log';

  IF v_col_type = 'jsonb' THEN
    CREATE OR REPLACE FUNCTION private.jsonb_array_to_text_array_v1(p_val jsonb)
    RETURNS text[]
    LANGUAGE sql
    IMMUTABLE
    STRICT
    SET search_path = pg_catalog
    AS $conv$
      SELECT COALESCE(array_agg(elem ORDER BY ord), '{}'::text[])
        FROM jsonb_array_elements_text(p_val) WITH ORDINALITY AS t(elem, ord);
    $conv$;
    REVOKE ALL ON FUNCTION private.jsonb_array_to_text_array_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;

    ALTER TABLE public.habits ALTER COLUMN completion_log DROP DEFAULT;
    ALTER TABLE public.habits
      ALTER COLUMN completion_log TYPE text[]
      USING private.jsonb_array_to_text_array_v1(completion_log);
    ALTER TABLE public.habits ALTER COLUMN completion_log SET DEFAULT '{}'::text[];
    ALTER TABLE public.habits ALTER COLUMN completion_log SET NOT NULL;
  END IF;

  ALTER TABLE public.habits ALTER COLUMN author_id SET NOT NULL;

  SELECT confdeltype INTO v_author_fk_del
    FROM pg_constraint
   WHERE conrelid = 'public.habits'::regclass
     AND conname = 'habits_author_id_fkey';
  IF v_author_fk_del IS DISTINCT FROM 'c' THEN
    ALTER TABLE public.habits DROP CONSTRAINT IF EXISTS habits_author_id_fkey;
    ALTER TABLE public.habits
      ADD CONSTRAINT habits_author_id_fkey
      FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.habits'::regclass AND conname = 'habits_published_requires_reviewer'
  ) THEN
    ALTER TABLE public.habits
      ADD CONSTRAINT habits_published_requires_reviewer
      CHECK (status <> 'published' OR (reviewer_id IS NOT NULL AND published_at IS NOT NULL));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.habits'::regclass AND conname = 'habits_completion_log_dates'
  ) THEN
    ALTER TABLE public.habits
      ADD CONSTRAINT habits_completion_log_dates
      CHECK (public.is_valid_habit_completion_log(completion_log));
  END IF;
END
$reconcile_habits$;

CREATE INDEX IF NOT EXISTS habits_public_published_at_idx
  ON public.habits (published_at DESC, id)
  WHERE status = 'published';
CREATE INDEX IF NOT EXISTS habits_author_updated_at_idx
  ON public.habits (author_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS habits_new_routine_search_idx
  ON public.habits USING gin (to_tsvector('english', new_routine));

ALTER TABLE public.habits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.habits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.habits TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_habits_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.save_private_habit_v1(
  p_habit_id text,
  p_author_id uuid,
  p_new_routine text,
  p_anchor_habit text,
  p_timing text,
  p_reward text,
  p_topic text,
  p_milestone_id text,
  p_mission_id text,
  p_completion_log text[],
  p_target_streak integer,
  p_author_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  saved public.habits%ROWTYPE;
BEGIN
  IF p_habit_id IS NULL OR p_habit_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_author_id IS NULL
     OR p_new_routine IS NULL OR length(btrim(p_new_routine)) NOT BETWEEN 1 AND 300
     OR p_anchor_habit IS NULL OR length(btrim(p_anchor_habit)) NOT BETWEEN 1 AND 200
     OR p_timing IS NULL OR p_timing NOT IN ('before', 'after')
     OR p_reward IS NULL OR length(btrim(p_reward)) NOT BETWEEN 1 AND 200
     OR p_topic IS NULL OR p_topic !~ '^[A-Za-z0-9_-]{1,80}$'
     OR p_target_streak IS NULL OR p_target_streak NOT BETWEEN 1 AND 365
     OR p_author_name IS NULL OR length(btrim(p_author_name)) NOT BETWEEN 1 AND 80
     OR p_completion_log IS NULL
     OR NOT public.is_valid_habit_completion_log(p_completion_log)
     OR (p_milestone_id IS NOT NULL AND length(p_milestone_id) > 120)
     OR (p_mission_id IS NOT NULL AND length(p_mission_id) > 120)
  THEN
    RAISE EXCEPTION 'Invalid habit data' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.habits (
    id, author_id, new_routine, anchor_habit, timing, reward, topic,
    milestone_id, mission_id, completion_log, target_streak, author_name,
    status, reviewer_id, published_at, created_at, updated_at
  )
  VALUES (
    p_habit_id, p_author_id, btrim(p_new_routine), btrim(p_anchor_habit),
    p_timing, btrim(p_reward), p_topic, p_milestone_id, p_mission_id,
    p_completion_log, p_target_streak, btrim(p_author_name),
    'private', NULL, NULL, now(), now()
  )
  ON CONFLICT (id) DO UPDATE SET
    new_routine = EXCLUDED.new_routine,
    anchor_habit = EXCLUDED.anchor_habit,
    timing = EXCLUDED.timing,
    reward = EXCLUDED.reward,
    topic = EXCLUDED.topic,
    milestone_id = EXCLUDED.milestone_id,
    mission_id = EXCLUDED.mission_id,
    completion_log = EXCLUDED.completion_log,
    target_streak = EXCLUDED.target_streak,
    author_name = EXCLUDED.author_name,
    updated_at = now()
  WHERE public.habits.author_id = EXCLUDED.author_id
    AND public.habits.status = 'private'
  RETURNING * INTO saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Habit is not editable' USING ERRCODE = '42501';
  END IF;
  RETURN to_jsonb(saved);
END;
$func$;

CREATE OR REPLACE FUNCTION public.delete_private_habit_v1(
  p_habit_id text,
  p_author_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  deleted_count integer;
BEGIN
  IF p_habit_id IS NULL OR p_habit_id !~ '^[A-Za-z0-9_-]{1,120}$' OR p_author_id IS NULL THEN
    RAISE EXCEPTION 'Invalid habit identity' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.habits
  WHERE id = p_habit_id AND author_id = p_author_id AND status = 'private';
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count = 1;
END;
$func$;

REVOKE ALL ON FUNCTION public.save_private_habit_v1(text,uuid,text,text,text,text,text,text,text,text[],integer,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_private_habit_v1(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_private_habit_v1(text,uuid,text,text,text,text,text,text,text,text[],integer,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_private_habit_v1(text,uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. D11 — Deduplicate auth.users trigger & harden handle_new_user() + grants
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS handle_new_user ON auth.users;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  supplied_username text;
  fallback_username text;
  chosen_name text;
  display_name_value text;
BEGIN
  supplied_username := lower(btrim(coalesce(new.raw_user_meta_data->>'username', '')));
  display_name_value := left(
    btrim(coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'display_name', '')),
    80
  );
  fallback_username := 'u_' || left(replace(new.id::text, '-', ''), 30);

  IF supplied_username ~ '^[A-Za-z0-9_]{3,32}$' THEN
    chosen_name := supplied_username;
  ELSE
    chosen_name := fallback_username;
  END IF;

  INSERT INTO public.profiles (id, username, display_name)
  VALUES (new.id, chosen_name, display_name_value)
  ON CONFLICT DO NOTHING;

  IF NOT FOUND THEN
    INSERT INTO public.profiles (id, username, display_name)
    VALUES (new.id, fallback_username, display_name_value)
    ON CONFLICT (id) DO NOTHING;
  END IF;

  RETURN new;
END;
$func$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DO $ensure_auth_trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'auth.users'::regclass
       AND tgname = 'on_auth_user_created'
       AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
  END IF;
END
$ensure_auth_trigger$;

-- Reassert zero PUBLIC/browser execution on internal brain collaboration helpers.
DO $revoke_brain_collab_internal$
BEGIN
  IF to_regprocedure('public.brain_collaboration_snapshot_live_v1(text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.brain_collaboration_snapshot_live_v1(text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.brain_collaboration_validate_snapshot_v1(text,jsonb)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.brain_collaboration_validate_snapshot_v1(text,jsonb) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END
$revoke_brain_collab_internal$;

-- ---------------------------------------------------------------------------
-- 7. Postflight assertions
-- ---------------------------------------------------------------------------
DO $postflight$
DECLARE
  v_table_grants bigint;
  v_private_usage boolean;
  v_enabled_flags bigint;
BEGIN
  SELECT count(*) INTO v_table_grants
    FROM information_schema.role_table_grants
   WHERE table_schema = 'public'
     AND table_name IN (
       'posts', 'comments', 'reactions', 'communities', 'community_members',
       'habits', 'user_follows', 'reports', 'profiles'
     )
     AND grantee IN ('PUBLIC', 'anon', 'authenticated');
  IF v_table_grants > 0 THEN
    RAISE EXCEPTION 'Primary reconciliation postflight failed: % residual table grants for PUBLIC/anon/authenticated',
      v_table_grants;
  END IF;

  SELECT (has_schema_privilege('anon', 'private', 'USAGE')
          OR has_schema_privilege('authenticated', 'private', 'USAGE'))
    INTO v_private_usage;
  IF v_private_usage THEN
    RAISE EXCEPTION 'Primary reconciliation postflight failed: anon or authenticated still has USAGE on schema private';
  END IF;

  SELECT count(*) INTO v_enabled_flags
    FROM public.server_feature_flags
   WHERE enabled = true;
  IF v_enabled_flags > 0 THEN
    RAISE EXCEPTION 'Primary reconciliation postflight failed: % server_feature_flags are enabled',
      v_enabled_flags;
  END IF;
END
$postflight$;

COMMIT;
