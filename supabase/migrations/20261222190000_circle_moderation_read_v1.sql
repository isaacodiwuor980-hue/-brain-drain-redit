-- Read-only Circle moderation views. Results are returned only through
-- service-role RPCs after checking the viewer's current Circle capability.
BEGIN;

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
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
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
  LIMIT 100;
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
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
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

REVOKE ALL ON FUNCTION public.list_community_member_bans_v1(text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.list_community_member_moderation_audit_v1(text,uuid,integer)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_community_member_bans_v1(text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_member_moderation_audit_v1(text,uuid,integer) TO service_role;

COMMIT;
