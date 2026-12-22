BEGIN;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_community_invitations_v1', false)
ON CONFLICT (name) DO UPDATE SET enabled = false;

CREATE TABLE IF NOT EXISTS public.community_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitations_request_v1
  ON public.community_invitations (community_id, created_by, request_id)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_circle_created_v1
  ON public.community_invitations (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitations_created_by_v1
  ON public.community_invitations (created_by)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_target_user_v1
  ON public.community_invitations (target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_invitation_acceptances (
  invitation_id uuid NOT NULL REFERENCES public.community_invitations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, user_id),
  UNIQUE (invitation_id, request_id)
);

CREATE INDEX IF NOT EXISTS community_invitation_acceptances_user_v1
  ON public.community_invitation_acceptances (user_id);

CREATE TABLE IF NOT EXISTS public.community_invitation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  invitation_id uuid REFERENCES public.community_invitations(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('invitation_created','invitation_revoked','invitation_accepted')),
  request_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitation_audit_request_v1
  ON public.community_invitation_audit (community_id, actor_id, request_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_circle_created_v1
  ON public.community_invitation_audit (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitation_audit_invitation_v1
  ON public.community_invitation_audit (invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_actor_v1
  ON public.community_invitation_audit (actor_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_target_v1
  ON public.community_invitation_audit (target_user_id)
  WHERE target_user_id IS NOT NULL;

ALTER TABLE public.community_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_acceptances FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_audit FROM PUBLIC, anon, authenticated, service_role;

-- Private Circles are only creatable or selectable when the invitation release
-- interlock is enabled. The API has matching source/env/database gates.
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
     OR p_privacy IS NULL OR p_privacy NOT IN ('public', 'restricted', 'private')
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

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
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

REVOKE ALL ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id text,
  p_actor_id uuid,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $circle_settings$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL
     OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted', 'private')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
  END IF;

  IF p_tags IS NOT NULL THEN
    IF cardinality(p_tags) > 2
       OR array_position(p_tags, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
       OR EXISTS (
         SELECT 1
         FROM unnest(p_tags) AS tag
         WHERE tag <> lower(btrim(tag))
            OR tag NOT IN (
              'accountability', 'ai', 'art', 'books', 'business', 'career',
              'coding', 'design', 'education', 'finance', 'fitness', 'gamedev',
              'health', 'language', 'music', 'parenting', 'philosophy',
              'productivity', 'research', 'science', 'startups', 'students',
              'writing'
            )
       ) THEN
      RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1
  FROM public.communities AS circle
  WHERE circle.id = p_community_id
    AND circle.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_members AS membership
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_actor_id
      AND membership.membership_status = 'active'
      AND membership.role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner', 'co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name), name),
      description = COALESCE(p_description, description),
      tags = COALESCE(p_tags, tags),
      privacy = COALESCE(p_privacy, privacy),
      updated_at = now()
  WHERE id = p_community_id;

  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$circle_settings$;

REVOKE ALL ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_token_hash text,
  p_target_user_id uuid,
  p_max_uses integer,
  p_expires_at timestamptz,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS TABLE (
  invitation_id uuid,
  expires_at timestamptz,
  max_uses integer,
  use_count integer,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 50
     OR (p_target_user_id IS NOT NULL AND p_max_uses <> 1)
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '90 days'
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.request_fingerprint <> p_request_fingerprint
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    request_fingerprint, max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_request_fingerprint, p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 50),
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitations_request_v1
  ON public.community_invitations (community_id, created_by, request_id)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_circle_created_v1
  ON public.community_invitations (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitations_created_by_v1
  ON public.community_invitations (created_by)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_target_user_v1
  ON public.community_invitations (target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_invitation_acceptances (
  invitation_id uuid NOT NULL REFERENCES public.community_invitations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, user_id),
  UNIQUE (invitation_id, request_id)
);

CREATE INDEX IF NOT EXISTS community_invitation_acceptances_user_v1
  ON public.community_invitation_acceptances (user_id);

CREATE TABLE IF NOT EXISTS public.community_invitation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  invitation_id uuid REFERENCES public.community_invitations(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('invitation_created','invitation_revoked','invitation_accepted')),
  request_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitation_audit_request_v1
  ON public.community_invitation_audit (community_id, actor_id, request_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_circle_created_v1
  ON public.community_invitation_audit (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitation_audit_invitation_v1
  ON public.community_invitation_audit (invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_actor_v1
  ON public.community_invitation_audit (actor_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_target_v1
  ON public.community_invitation_audit (target_user_id)
  WHERE target_user_id IS NOT NULL;

ALTER TABLE public.community_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_acceptances FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_audit FROM PUBLIC, anon, authenticated, service_role;

-- Private Circles are only creatable or selectable when the invitation release
-- interlock is enabled. The API has matching source/env/database gates.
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
     OR p_privacy IS NULL OR p_privacy NOT IN ('public', 'restricted', 'private')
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

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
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

REVOKE ALL ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id text,
  p_actor_id uuid,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $circle_settings$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL
     OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted', 'private')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
  END IF;

  IF p_tags IS NOT NULL THEN
    IF cardinality(p_tags) > 2
       OR array_position(p_tags, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
       OR EXISTS (
         SELECT 1
         FROM unnest(p_tags) AS tag
         WHERE tag <> lower(btrim(tag))
            OR tag NOT IN (
              'accountability', 'ai', 'art', 'books', 'business', 'career',
              'coding', 'design', 'education', 'finance', 'fitness', 'gamedev',
              'health', 'language', 'music', 'parenting', 'philosophy',
              'productivity', 'research', 'science', 'startups', 'students',
              'writing'
            )
       ) THEN
      RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1
  FROM public.communities AS circle
  WHERE circle.id = p_community_id
    AND circle.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_members AS membership
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_actor_id
      AND membership.membership_status = 'active'
      AND membership.role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner', 'co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name), name),
      description = COALESCE(p_description, description),
      tags = COALESCE(p_tags, tags),
      privacy = COALESCE(p_privacy, privacy),
      updated_at = now()
  WHERE id = p_community_id;

  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$circle_settings$;

REVOKE ALL ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_token_hash text,
  p_target_user_id uuid,
  p_max_uses integer,
  p_expires_at timestamptz,
  p_request_id uuid
)
RETURNS TABLE (
  invitation_id uuid,
  expires_at timestamptz,
  max_uses integer,
  use_count integer,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 50
     OR (p_target_user_id IS NOT NULL AND p_max_uses <> 1)
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '90 days' THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
 THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 50),
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitations_request_v1
  ON public.community_invitations (community_id, created_by, request_id)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_circle_created_v1
  ON public.community_invitations (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitations_created_by_v1
  ON public.community_invitations (created_by)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_target_user_v1
  ON public.community_invitations (target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_invitation_acceptances (
  invitation_id uuid NOT NULL REFERENCES public.community_invitations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, user_id),
  UNIQUE (invitation_id, request_id)
);

CREATE INDEX IF NOT EXISTS community_invitation_acceptances_user_v1
  ON public.community_invitation_acceptances (user_id);

CREATE TABLE IF NOT EXISTS public.community_invitation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  invitation_id uuid REFERENCES public.community_invitations(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('invitation_created','invitation_revoked','invitation_accepted')),
  request_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitation_audit_request_v1
  ON public.community_invitation_audit (community_id, actor_id, request_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_circle_created_v1
  ON public.community_invitation_audit (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitation_audit_invitation_v1
  ON public.community_invitation_audit (invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_actor_v1
  ON public.community_invitation_audit (actor_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_target_v1
  ON public.community_invitation_audit (target_user_id)
  WHERE target_user_id IS NOT NULL;

ALTER TABLE public.community_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_acceptances FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_audit FROM PUBLIC, anon, authenticated, service_role;

-- Private Circles are only creatable or selectable when the invitation release
-- interlock is enabled. The API has matching source/env/database gates.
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
     OR p_privacy IS NULL OR p_privacy NOT IN ('public', 'restricted', 'private')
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

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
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

REVOKE ALL ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id text,
  p_actor_id uuid,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $circle_settings$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL
     OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted', 'private')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
  END IF;

  IF p_tags IS NOT NULL THEN
    IF cardinality(p_tags) > 2
       OR array_position(p_tags, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
       OR EXISTS (
         SELECT 1
         FROM unnest(p_tags) AS tag
         WHERE tag <> lower(btrim(tag))
            OR tag NOT IN (
              'accountability', 'ai', 'art', 'books', 'business', 'career',
              'coding', 'design', 'education', 'finance', 'fitness', 'gamedev',
              'health', 'language', 'music', 'parenting', 'philosophy',
              'productivity', 'research', 'science', 'startups', 'students',
              'writing'
            )
       ) THEN
      RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1
  FROM public.communities AS circle
  WHERE circle.id = p_community_id
    AND circle.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_members AS membership
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_actor_id
      AND membership.membership_status = 'active'
      AND membership.role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner', 'co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name), name),
      description = COALESCE(p_description, description),
      tags = COALESCE(p_tags, tags),
      privacy = COALESCE(p_privacy, privacy),
      updated_at = now()
  WHERE id = p_community_id;

  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$circle_settings$;

REVOKE ALL ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_token_hash text,
  p_target_user_id uuid,
  p_max_uses integer,
  p_expires_at timestamptz,
  p_request_id uuid
)
RETURNS TABLE (
  invitation_id uuid,
  expires_at timestamptz,
  max_uses integer,
  use_count integer,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 50
     OR (p_target_user_id IS NOT NULL AND p_max_uses <> 1)
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '90 days' THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
 THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    request_fingerprint, max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_request_fingerprint, p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 50),
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitations_request_v1
  ON public.community_invitations (community_id, created_by, request_id)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_circle_created_v1
  ON public.community_invitations (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitations_created_by_v1
  ON public.community_invitations (created_by)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_target_user_v1
  ON public.community_invitations (target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_invitation_acceptances (
  invitation_id uuid NOT NULL REFERENCES public.community_invitations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, user_id),
  UNIQUE (invitation_id, request_id)
);

CREATE INDEX IF NOT EXISTS community_invitation_acceptances_user_v1
  ON public.community_invitation_acceptances (user_id);

CREATE TABLE IF NOT EXISTS public.community_invitation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  invitation_id uuid REFERENCES public.community_invitations(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('invitation_created','invitation_revoked','invitation_accepted')),
  request_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitation_audit_request_v1
  ON public.community_invitation_audit (community_id, actor_id, request_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_circle_created_v1
  ON public.community_invitation_audit (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitation_audit_invitation_v1
  ON public.community_invitation_audit (invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_actor_v1
  ON public.community_invitation_audit (actor_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_target_v1
  ON public.community_invitation_audit (target_user_id)
  WHERE target_user_id IS NOT NULL;

ALTER TABLE public.community_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_acceptances FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_audit FROM PUBLIC, anon, authenticated, service_role;

-- Private Circles are only creatable or selectable when the invitation release
-- interlock is enabled. The API has matching source/env/database gates.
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
     OR p_privacy IS NULL OR p_privacy NOT IN ('public', 'restricted', 'private')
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

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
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

REVOKE ALL ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id text,
  p_actor_id uuid,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $circle_settings$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL
     OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted', 'private')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
  END IF;

  IF p_tags IS NOT NULL THEN
    IF cardinality(p_tags) > 2
       OR array_position(p_tags, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
       OR EXISTS (
         SELECT 1
         FROM unnest(p_tags) AS tag
         WHERE tag <> lower(btrim(tag))
            OR tag NOT IN (
              'accountability', 'ai', 'art', 'books', 'business', 'career',
              'coding', 'design', 'education', 'finance', 'fitness', 'gamedev',
              'health', 'language', 'music', 'parenting', 'philosophy',
              'productivity', 'research', 'science', 'startups', 'students',
              'writing'
            )
       ) THEN
      RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1
  FROM public.communities AS circle
  WHERE circle.id = p_community_id
    AND circle.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_members AS membership
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_actor_id
      AND membership.membership_status = 'active'
      AND membership.role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner', 'co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name), name),
      description = COALESCE(p_description, description),
      tags = COALESCE(p_tags, tags),
      privacy = COALESCE(p_privacy, privacy),
      updated_at = now()
  WHERE id = p_community_id;

  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$circle_settings$;

REVOKE ALL ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_token_hash text,
  p_target_user_id uuid,
  p_max_uses integer,
  p_expires_at timestamptz,
  p_request_id uuid
)
RETURNS TABLE (
  invitation_id uuid,
  expires_at timestamptz,
  max_uses integer,
  use_count integer,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 50
     OR (p_target_user_id IS NOT NULL AND p_max_uses <> 1)
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '90 days' THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
 THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 50),
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitations_request_v1
  ON public.community_invitations (community_id, created_by, request_id)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_circle_created_v1
  ON public.community_invitations (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitations_created_by_v1
  ON public.community_invitations (created_by)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitations_target_user_v1
  ON public.community_invitations (target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_invitation_acceptances (
  invitation_id uuid NOT NULL REFERENCES public.community_invitations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, user_id),
  UNIQUE (invitation_id, request_id)
);

CREATE INDEX IF NOT EXISTS community_invitation_acceptances_user_v1
  ON public.community_invitation_acceptances (user_id);

CREATE TABLE IF NOT EXISTS public.community_invitation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  invitation_id uuid REFERENCES public.community_invitations(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('invitation_created','invitation_revoked','invitation_accepted')),
  request_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_invitation_audit_request_v1
  ON public.community_invitation_audit (community_id, actor_id, request_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_circle_created_v1
  ON public.community_invitation_audit (community_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_invitation_audit_invitation_v1
  ON public.community_invitation_audit (invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_actor_v1
  ON public.community_invitation_audit (actor_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_invitation_audit_target_v1
  ON public.community_invitation_audit (target_user_id)
  WHERE target_user_id IS NOT NULL;

ALTER TABLE public.community_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_invitation_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_acceptances FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_invitation_audit FROM PUBLIC, anon, authenticated, service_role;

-- Private Circles are only creatable or selectable when the invitation release
-- interlock is enabled. The API has matching source/env/database gates.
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
     OR p_privacy IS NULL OR p_privacy NOT IN ('public', 'restricted', 'private')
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

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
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

REVOKE ALL ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_community_v1(text, uuid, text, text, text, text, text, text, text, text[], text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id text,
  p_actor_id uuid,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $circle_settings$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL
     OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted', 'private')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_privacy = 'private' AND (
    NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
    OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true)
  ) THEN
    RAISE EXCEPTION 'Invite-only Circles are disabled' USING ERRCODE = '42501';
  END IF;

  IF p_tags IS NOT NULL THEN
    IF cardinality(p_tags) > 2
       OR array_position(p_tags, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
       OR EXISTS (
         SELECT 1
         FROM unnest(p_tags) AS tag
         WHERE tag <> lower(btrim(tag))
            OR tag NOT IN (
              'accountability', 'ai', 'art', 'books', 'business', 'career',
              'coding', 'design', 'education', 'finance', 'fitness', 'gamedev',
              'health', 'language', 'music', 'parenting', 'philosophy',
              'productivity', 'research', 'science', 'startups', 'students',
              'writing'
            )
       ) THEN
      RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1
  FROM public.communities AS circle
  WHERE circle.id = p_community_id
    AND circle.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_members AS membership
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_actor_id
      AND membership.membership_status = 'active'
      AND membership.role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner', 'co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name), name),
      description = COALESCE(p_description, description),
      tags = COALESCE(p_tags, tags),
      privacy = COALESCE(p_privacy, privacy),
      updated_at = now()
  WHERE id = p_community_id;

  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$circle_settings$;

REVOKE ALL ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_token_hash text,
  p_target_user_id uuid,
  p_max_uses integer,
  p_expires_at timestamptz,
  p_request_id uuid
)
RETURNS TABLE (
  invitation_id uuid,
  expires_at timestamptz,
  max_uses integer,
  use_count integer,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 50
     OR (p_target_user_id IS NOT NULL AND p_max_uses <> 1)
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '90 days' THEN
    RAISE EXCEPTION 'Invalid Circle invitation' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id
    AND created_by = p_actor_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_invitation.token_hash <> p_token_hash
       OR v_invitation.target_user_id IS DISTINCT FROM p_target_user_id
       OR v_invitation.max_uses <> p_max_uses THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
      v_invitation.use_count, v_invitation.revoked_at;
    RETURN;
  END IF;

  INSERT INTO public.community_invitations (
    community_id, token_hash, created_by, target_user_id, request_id,
    max_uses, expires_at
  )
  VALUES (
    p_community_id, p_token_hash, p_actor_id, p_target_user_id, p_request_id,
    p_max_uses, p_expires_at
  )
  RETURNING * INTO v_invitation;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_actor_id, p_target_user_id,
    'invitation_created', p_request_id,
    jsonb_build_object('max_uses', p_max_uses, 'expires_at', p_expires_at)
  );

  RETURN QUERY SELECT v_invitation.id, v_invitation.expires_at, v_invitation.max_uses,
    v_invitation.use_count, v_invitation.revoked_at;
END;
$create_invite$;

CREATE OR REPLACE FUNCTION public.list_community_invitations_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  invitation_id uuid,
  created_by uuid,
  target_user_id uuid,
  max_uses integer,
  use_count integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_invites$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT invitation.id, invitation.created_by, invitation.target_user_id,
    invitation.max_uses, invitation.use_count, invitation.expires_at,
    invitation.revoked_at, invitation.created_at
  FROM public.community_invitations AS invitation
  WHERE invitation.community_id = p_community_id
  ORDER BY invitation.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
END;
$list_invites$;

CREATE OR REPLACE FUNCTION public.revoke_community_invitation_v1(
  p_community_id text,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $revoke_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_existing public.community_invitation_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_invitation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle invitation revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'membership_approval') THEN
    RAISE EXCEPTION 'Circle invitation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_invitation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action <> 'invitation_revoked' OR v_existing.invitation_id <> p_invitation_id THEN
      RAISE EXCEPTION 'Invitation idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN true;
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE id = p_invitation_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_invitation.revoked_at IS NOT NULL THEN RETURN true; END IF;

  UPDATE public.community_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, p_invitation_id, p_actor_id, v_invitation.target_user_id,
    'invitation_revoked', p_request_id, '{}'::jsonb
  );
  RETURN true;
END;
$revoke_invite$;

CREATE OR REPLACE FUNCTION public.preview_community_invitation_v1(
  p_community_id text,
  p_token_hash text,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  community_id text,
  name text,
  description text,
  icon text,
  image text,
  member_count integer,
  privacy text,
  expires_at timestamptz,
  max_uses integer,
  use_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $preview_invite$
BEGIN
  IF p_community_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT circle.id, circle.name, circle.description, circle.icon,
    COALESCE(circle.image, circle.cover_image), circle.member_count, circle.privacy,
    invitation.expires_at, invitation.max_uses, invitation.use_count
  FROM public.community_invitations AS invitation
  JOIN public.communities AS circle ON circle.id = invitation.community_id
  WHERE invitation.community_id = p_community_id
    AND invitation.token_hash = p_token_hash
    AND (invitation.target_user_id IS NULL OR invitation.target_user_id = p_user_id)
    AND invitation.revoked_at IS NULL
    AND invitation.expires_at > now()
    AND invitation.use_count < invitation.max_uses
    AND circle.is_active = true
  LIMIT 1;
END;
$preview_invite$;

CREATE OR REPLACE FUNCTION public.accept_community_invitation_v1(
  p_community_id text,
  p_user_id uuid,
  p_token_hash text,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $accept_invite$
DECLARE
  v_invitation public.community_invitations%ROWTYPE;
  v_acceptance public.community_invitation_acceptances%ROWTYPE;
  v_membership public.community_members%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_request_id IS NULL
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle invitation acceptance' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_invitations_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle invitations are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_user_id
    AND revoked_at IS NULL
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id
      AND user_id = p_user_id
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RETURN 'banned';
  END IF;

  SELECT * INTO v_invitation
  FROM public.community_invitations
  WHERE community_id = p_community_id AND token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF v_invitation.target_user_id IS NOT NULL AND v_invitation.target_user_id <> p_user_id THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND request_id = p_request_id;
  IF FOUND AND v_acceptance.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Invitation acceptance idempotency key belongs to another account' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_acceptance
  FROM public.community_invitation_acceptances
  WHERE invitation_id = v_invitation.id AND user_id = p_user_id;
  IF FOUND THEN
    SELECT * INTO v_membership
    FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id;
    IF FOUND AND v_membership.membership_status = 'active' THEN RETURN 'active'; END IF;
    RETURN 'already_accepted';
  END IF;

  SELECT * INTO v_membership
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND v_membership.membership_status = 'active' THEN
    RETURN 'already_member';
  END IF;
  -- A prior leave/removal/decline must not be silently treated as a successful
  -- invitation acceptance. Only a fresh account or pending request can join.
  IF FOUND AND v_membership.membership_status <> 'pending' THEN
    RETURN 'not_eligible';
  END IF;

  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now()
     OR v_invitation.use_count >= v_invitation.max_uses THEN
    RETURN 'invalid';
  END IF;

  IF FOUND AND v_membership.membership_status = 'pending' THEN
    UPDATE public.community_members
    SET membership_status = 'active', joined_at = now()
    WHERE community_id = p_community_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.community_members (community_id, user_id, role, membership_status, joined_at)
    VALUES (p_community_id, p_user_id, 'contributor', 'active', now())
    ON CONFLICT (community_id, user_id) DO UPDATE
      SET membership_status = 'active', joined_at = now()
      WHERE public.community_members.membership_status = 'pending';
  END IF;

  INSERT INTO public.community_invitation_acceptances (invitation_id, user_id, request_id)
  VALUES (v_invitation.id, p_user_id, p_request_id);

  UPDATE public.community_invitations
  SET use_count = use_count + 1
  WHERE id = v_invitation.id;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  INSERT INTO public.community_invitation_audit (
    community_id, invitation_id, actor_id, target_user_id, action, request_id, metadata
  )
  VALUES (
    p_community_id, v_invitation.id, p_user_id, p_user_id,
    'invitation_accepted', p_request_id, '{}'::jsonb
  );

  RETURN 'active';
END;
$accept_invite$;

REVOKE ALL ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_invitation_v1(text, uuid, text, uuid, integer, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_invitations_v1(text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_community_invitation_v1(text, uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_community_invitation_v1(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_community_invitation_v1(text, uuid, text, uuid)
  TO service_role;

COMMIT;
