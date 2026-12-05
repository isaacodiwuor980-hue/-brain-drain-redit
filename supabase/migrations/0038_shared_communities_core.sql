-- Server-owned Circle metadata and membership workflow.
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
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

ALTER TABLE public.communities
  ADD CONSTRAINT communities_privacy_check
  CHECK (privacy IN ('public', 'restricted', 'private'));

ALTER TABLE public.communities
  ADD CONSTRAINT communities_tags_limit
  CHECK (cardinality(tags) <= 30);

ALTER TABLE public.communities
  ADD CONSTRAINT communities_tags_no_nulls
  CHECK (array_position(tags, NULL) IS NULL);

ALTER TABLE public.community_members
  ADD COLUMN IF NOT EXISTS membership_status text NOT NULL DEFAULT 'active';

ALTER TABLE public.community_members
  ADD CONSTRAINT community_membership_status_check
  CHECK (membership_status IN ('active', 'pending'));

UPDATE public.community_members SET role = 'contributor' WHERE role = 'member';
ALTER TABLE public.community_members ALTER COLUMN role SET DEFAULT 'contributor';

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
