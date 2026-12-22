-- Circle member lifecycle: decline, remove, ban and unban.
-- This migration extends the existing Circle schema and the separate admin
-- assignment hierarchy. It does not enable the shared Circle feature gate.
-- Apply only after migration provenance and a primary-derived restore pass.

BEGIN;

CREATE TABLE IF NOT EXISTS public.community_member_bans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason_code text NOT NULL CHECK (
    reason_code IN ('spam','harassment','safety','off_topic','repeated_disruption','other')
  ),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL) OR revoked_at IS NOT NULL)
);

-- One current ban per Circle/account. Expired bans are replaced in place by
-- the next ban operation; explicit unban sets revoked_at.
CREATE UNIQUE INDEX IF NOT EXISTS community_member_bans_one_current_v1
  ON public.community_member_bans (community_id,user_id)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS community_member_bans_expiry_v1
  ON public.community_member_bans (expires_at)
  WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_member_moderation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  target_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (
    action IN ('membership_declined','member_removed','member_banned','member_unbanned')
  ),
  reason_code text CHECK (
    reason_code IS NULL OR reason_code IN ('spam','harassment','safety','off_topic','repeated_disruption','other')
  ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_member_moderation_request_v1_unique
    UNIQUE (community_id,actor_id,request_id)
);
CREATE INDEX IF NOT EXISTS community_member_moderation_timeline_v1
  ON public.community_member_moderation_audit (community_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS community_member_moderation_target_v1
  ON public.community_member_moderation_audit (community_id,target_user_id,created_at DESC);

ALTER TABLE public.community_member_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_member_moderation_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.community_member_bans FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON TABLE public.community_member_moderation_audit FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.community_member_bans TO service_role;
GRANT SELECT ON TABLE public.community_member_moderation_audit TO service_role;

CREATE OR REPLACE FUNCTION public.can_manage_community_members_v1(
  p_community_id text,
  p_actor_id uuid,
  p_capability text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $permission$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL
     OR p_capability NOT IN ('membership_approval','content_moderation') THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_actor_id
      AND membership_status = 'active' AND role IN ('steward','curator')
  ) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
      AND CASE p_capability
        WHEN 'membership_approval' THEN assignment.membership_approval
        WHEN 'content_moderation' THEN assignment.content_moderation
        ELSE false
      END
  );
END;
$permission$;

CREATE OR REPLACE FUNCTION public.decline_community_member_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $decline$
DECLARE
  v_action text;
  v_target uuid;
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL
     OR p_request_id IS NULL OR p_actor_id = p_member_id THEN
    RAISE EXCEPTION 'Invalid Circle membership decline request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT action,target_user_id INTO v_action,v_target
  FROM public.community_member_moderation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_action = 'membership_declined' AND v_target = p_member_id THEN RETURN true; END IF;
    RAISE EXCEPTION 'Circle member request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id,p_actor_id,'membership_approval') THEN
    RETURN false;
  END IF;

  DELETE FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_member_id
    AND membership_status = 'pending';
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed <> 1 THEN RETURN false; END IF;

  INSERT INTO public.community_member_moderation_audit (
    community_id,actor_id,target_user_id,action,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_member_id,'membership_declined',
    jsonb_build_object('membership_status','pending'),p_request_id
  );
  RETURN true;
END;
$decline$;

CREATE OR REPLACE FUNCTION public.remove_community_member_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid,
  p_reason_code text,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $remove$
DECLARE
  v_action text;
  v_target uuid;
  v_reason text;
  v_member_role text;
  v_status text;
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL OR p_request_id IS NULL
     OR p_actor_id = p_member_id
     OR p_reason_code IS NULL
     OR p_reason_code NOT IN ('spam','harassment','safety','off_topic','repeated_disruption','other') THEN
    RAISE EXCEPTION 'Invalid Circle member removal request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT action,target_user_id,reason_code
    INTO v_action,v_target,v_reason
  FROM public.community_member_moderation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_action = 'member_removed' AND v_target = p_member_id AND v_reason = p_reason_code THEN RETURN true; END IF;
    RAISE EXCEPTION 'Circle member request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation') THEN
    RETURN false;
  END IF;

  SELECT role,membership_status INTO v_member_role,v_status
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_member_id
  FOR UPDATE;
  IF NOT FOUND OR v_member_role = 'steward' THEN RETURN false; END IF;

  -- An administrator must first have their separate admin assignment revoked.
  IF EXISTS (
    SELECT 1 FROM public.community_admin_assignments
    WHERE community_id = p_community_id AND user_id = p_member_id AND revoked_at IS NULL
  ) THEN RETURN false; END IF;

  DELETE FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_member_id;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed <> 1 THEN RETURN false; END IF;

  IF v_status = 'active' THEN
    UPDATE public.communities
    SET member_count = (
      SELECT count(*)::integer FROM public.community_members
      WHERE community_id = p_community_id AND membership_status = 'active'
    )
    WHERE id = p_community_id;
  END IF;

  INSERT INTO public.community_member_moderation_audit (
    community_id,actor_id,target_user_id,action,reason_code,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_member_id,'member_removed',p_reason_code,
    jsonb_build_object('previous_status',v_status,'previous_role',v_member_role),p_request_id
  );
  RETURN true;
END;
$remove$;

CREATE OR REPLACE FUNCTION public.ban_community_member_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid,
  p_reason_code text,
  p_expires_at timestamptz,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $ban$
DECLARE
  v_action text;
  v_target uuid;
  v_reason text;
  v_metadata jsonb;
  v_member_role text;
  v_status text;
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL OR p_request_id IS NULL
     OR p_actor_id = p_member_id
     OR p_reason_code IS NULL
     OR p_reason_code NOT IN ('spam','harassment','safety','off_topic','repeated_disruption','other')
     OR (p_expires_at IS NOT NULL AND (p_expires_at <= now() OR p_expires_at > now() + interval '365 days')) THEN
    RAISE EXCEPTION 'Invalid Circle member ban request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  v_metadata := jsonb_build_object('expires_at',p_expires_at);
  SELECT action,target_user_id,reason_code,metadata
    INTO v_action,v_target,v_reason,v_metadata
  FROM public.community_member_moderation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_action = 'member_banned' AND v_target = p_member_id
       AND v_reason = p_reason_code
       AND v_metadata @> jsonb_build_object('expires_at',p_expires_at) THEN RETURN true; END IF;
    RAISE EXCEPTION 'Circle member request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation') THEN
    RETURN false;
  END IF;

  SELECT role,membership_status INTO v_member_role,v_status
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_member_id
  FOR UPDATE;
  IF NOT FOUND OR v_member_role = 'steward' THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.community_admin_assignments
    WHERE community_id = p_community_id AND user_id = p_member_id AND revoked_at IS NULL
  ) THEN RETURN false; END IF;

  INSERT INTO public.community_member_bans (
    community_id,user_id,reason_code,created_by,expires_at,revoked_by,revoked_at
  ) VALUES (
    p_community_id,p_member_id,p_reason_code,p_actor_id,p_expires_at,NULL,NULL
  )
  ON CONFLICT (community_id,user_id) WHERE revoked_at IS NULL
  DO UPDATE SET
    reason_code = EXCLUDED.reason_code,
    created_by = EXCLUDED.created_by,
    created_at = now(),
    expires_at = EXCLUDED.expires_at,
    revoked_by = NULL,
    revoked_at = NULL;

  DELETE FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_member_id;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed <> 1 THEN
    RAISE EXCEPTION 'Circle member changed during ban operation' USING ERRCODE = '40001';
  END IF;

  IF v_status = 'active' THEN
    UPDATE public.communities
    SET member_count = (
      SELECT count(*)::integer FROM public.community_members
      WHERE community_id = p_community_id AND membership_status = 'active'
    )
    WHERE id = p_community_id;
  END IF;

  INSERT INTO public.community_member_moderation_audit (
    community_id,actor_id,target_user_id,action,reason_code,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_member_id,'member_banned',p_reason_code,
    jsonb_build_object('previous_status',v_status,'previous_role',v_member_role,'expires_at',p_expires_at),p_request_id
  );
  RETURN true;
END;
$ban$;

CREATE OR REPLACE FUNCTION public.unban_community_member_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $unban$
DECLARE
  v_action text;
  v_target uuid;
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_member_id IS NULL OR p_request_id IS NULL
     OR p_actor_id = p_member_id THEN
    RAISE EXCEPTION 'Invalid Circle member unban request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT action,target_user_id INTO v_action,v_target
  FROM public.community_member_moderation_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_action = 'member_unbanned' AND v_target = p_member_id THEN RETURN true; END IF;
    RAISE EXCEPTION 'Circle member request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation') THEN
    RETURN false;
  END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now(),revoked_by = p_actor_id
  WHERE community_id = p_community_id AND user_id = p_member_id
    AND revoked_at IS NULL;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed <> 1 THEN RETURN false; END IF;

  INSERT INTO public.community_member_moderation_audit (
    community_id,actor_id,target_user_id,action,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_member_id,'member_unbanned',
    jsonb_build_object('ban_revoked',true),p_request_id
  );
  RETURN true;
END;
$unban$;

-- Enforce bans inside the same atomic join RPC. Expired bans are retired on
-- attempted rejoin; active bans never reveal moderation details to the member.
CREATE OR REPLACE FUNCTION public.join_community_v1(
  p_community_id text,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public,auth
AS $join$
DECLARE
  v_circle public.communities%ROWTYPE;
  v_status text;
  v_next_status text;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle membership request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_circle FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  UPDATE public.community_member_bans
  SET revoked_at = now()
  WHERE community_id = p_community_id AND user_id = p_user_id
    AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now();

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id AND user_id = p_user_id
      AND revoked_at IS NULL
  ) THEN RETURN 'banned'; END IF;

  SELECT membership_status INTO v_status
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id;
  IF FOUND THEN RETURN v_status; END IF;
  IF v_circle.privacy = 'private' THEN RETURN 'invite_required'; END IF;

  v_next_status := CASE WHEN v_circle.privacy = 'restricted' THEN 'pending' ELSE 'active' END;
  INSERT INTO public.community_members (community_id,user_id,role,membership_status,joined_at)
  VALUES (p_community_id,p_user_id,'contributor',v_next_status,now())
  ON CONFLICT (community_id,user_id) DO NOTHING;

  UPDATE public.communities
  SET member_count = (
    SELECT count(*)::integer FROM public.community_members
    WHERE community_id = p_community_id AND membership_status = 'active'
  )
  WHERE id = p_community_id;

  SELECT membership_status INTO v_status
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_user_id;
  RETURN coalesce(v_status,v_next_status);
END;
$join$;


CREATE OR REPLACE FUNCTION public.list_community_member_bans_v1(
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  user_id uuid,
  reason_code text,
  created_at timestamptz,
  expires_at timestamptz,
  created_by uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $list_bans$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}(text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.decline_community_member_v1(text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.remove_community_member_v1(text,uuid,uuid,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.unban_community_member_v1(text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.join_community_v1(text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.decline_community_member_v1(text,uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.remove_community_member_v1(text,uuid,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unban_community_member_v1(text,uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_community_v1(text,uuid) TO service_role;

COMMIT;

     OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle ban list request' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation') THEN
    RAISE EXCEPTION 'Circle moderation access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT ban.user_id,ban.reason_code,ban.created_at,ban.expires_at,ban.created_by
  FROM public.community_member_bans AS ban
  WHERE ban.community_id = p_community_id AND ban.revoked_at IS NULL
    AND (ban.expires_at IS NULL OR ban.expires_at > now())
  ORDER BY ban.created_at DESC,ban.user_id
  LIMIT 200;
END;
$list_bans$;

CREATE OR REPLACE FUNCTION public.list_community_member_moderation_audit_v1(
  p_community_id text,
  p_actor_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  actor_id uuid,
  target_user_id uuid,
  action text,
  reason_code text,
  metadata jsonb,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog,public
AS $list_audit$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}(text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.decline_community_member_v1(text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.remove_community_member_v1(text,uuid,uuid,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.unban_community_member_v1(text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.join_community_v1(text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.decline_community_member_v1(text,uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.remove_community_member_v1(text,uuid,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unban_community_member_v1(text,uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_community_v1(text,uuid) TO service_role;

COMMIT;

     OR p_actor_id IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid Circle moderation audit request' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation') THEN
    RAISE EXCEPTION 'Circle moderation access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT audit.id,audit.actor_id,audit.target_user_id,audit.action,
         audit.reason_code,audit.metadata,audit.created_at
  FROM public.community_member_moderation_audit AS audit
  WHERE audit.community_id = p_community_id
  ORDER BY audit.created_at DESC,audit.id DESC
  LIMIT p_limit;
END;
$list_audit$;

REVOKE ALL ON FUNCTION public.can_manage_community_members_v1(text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.decline_community_member_v1(text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.remove_community_member_v1(text,uuid,uuid,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.unban_community_member_v1(text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.join_community_v1(text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.decline_community_member_v1(text,uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.remove_community_member_v1(text,uuid,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unban_community_member_v1(text,uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_community_v1(text,uuid) TO service_role;

COMMIT;
