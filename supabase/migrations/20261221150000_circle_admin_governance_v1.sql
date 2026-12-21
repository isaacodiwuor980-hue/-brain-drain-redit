-- Separate Circle administration hierarchy. Existing Circle membership roles
-- (steward/curator/contributor/observer) and stewardship transfer are untouched.
-- Feature remains unavailable until the API, tests and deployment gates are verified.

BEGIN;

CREATE TABLE IF NOT EXISTS public.community_admin_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  admin_role text NOT NULL CHECK (admin_role IN ('owner','co_owner','admin','moderator')),
  membership_approval boolean NOT NULL DEFAULT false,
  role_assignment boolean NOT NULL DEFAULT false,
  content_moderation boolean NOT NULL DEFAULT false,
  assigned_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL) OR revoked_at IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_admin_one_active_assignment_v1
  ON public.community_admin_assignments (community_id, user_id)
  WHERE revoked_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS community_admin_one_active_owner_v1
  ON public.community_admin_assignments (community_id)
  WHERE admin_role = 'owner' AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS community_admin_active_role_v1
  ON public.community_admin_assignments (community_id, admin_role, assigned_at)
  WHERE revoked_at IS NULL;

-- Admin appointments require a trusted, server-written qualification receipt.
-- No browser or authenticated-user write grant is provided. The qualifying
-- badge pipeline must populate this table from verified evidence before Admin
-- appointments can succeed.
CREATE TABLE IF NOT EXISTS public.community_admin_qualifications (
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  badge_key text NOT NULL CHECK (badge_key = 'top_poster'),
  evidence_ref text NOT NULL CHECK (length(btrim(evidence_ref)) BETWEEN 1 AND 240),
  verified_at timestamptz NOT NULL DEFAULT now(),
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  PRIMARY KEY (community_id, user_id, badge_key)
);

CREATE TABLE IF NOT EXISTS public.community_admin_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('owner_bootstrapped','owner_transferred','role_assigned','role_revoked')),
  admin_role text CHECK (admin_role IS NULL OR admin_role IN ('owner','co_owner','admin','moderator')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_admin_audit_request_v1_unique UNIQUE (community_id, actor_id, request_id)
);

CREATE INDEX IF NOT EXISTS community_admin_audit_timeline_v1
  ON public.community_admin_audit (community_id, created_at DESC, id DESC);

ALTER TABLE public.community_admin_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_admin_qualifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_admin_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_admin_assignments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.community_admin_qualifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.community_admin_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.community_admin_assignments TO service_role;
GRANT ALL ON TABLE public.community_admin_qualifications TO service_role;
GRANT ALL ON TABLE public.community_admin_audit TO service_role;

CREATE OR REPLACE FUNCTION public.bootstrap_community_owner_v1(
  p_community_id text,
  p_actor_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $bootstrap$
DECLARE
  v_existing_owner uuid;
  v_inserted integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle owner bootstrap request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Bootstrap is an explicit, self-service transition by the current active
  -- steward. It does not rewrite community_members.role or transfer stewardship.
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_actor_id
      AND membership_status = 'active'
      AND role = 'steward'
  ) THEN
    RETURN false;
  END IF;

  SELECT user_id INTO v_existing_owner
  FROM public.community_admin_assignments
  WHERE community_id = p_community_id
    AND admin_role = 'owner'
    AND revoked_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    RETURN v_existing_owner = p_actor_id;
  END IF;

  INSERT INTO public.community_admin_assignments (
    community_id,user_id,admin_role,membership_approval,role_assignment,content_moderation,assigned_by
  ) VALUES (p_community_id,p_actor_id,'owner',true,true,true,p_actor_id);

  INSERT INTO public.community_admin_audit (
    community_id,actor_id,target_user_id,action,admin_role,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_actor_id,'owner_bootstrapped','owner',
    jsonb_build_object('source_membership_role','steward','stewardship_changed',false),p_request_id
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted = 1;
END;
$bootstrap$;

CREATE OR REPLACE FUNCTION public.set_community_admin_assignment_v1(
  p_community_id text,
  p_actor_id uuid,
  p_target_user_id uuid,
  p_admin_role text,
  p_revoke boolean,
  p_membership_approval boolean,
  p_role_assignment boolean,
  p_content_moderation boolean,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $assignment$
DECLARE
  v_actor_role text;
  v_actor_can_assign boolean;
  v_target_role text;
  v_existing_action text;
  v_existing_target uuid;
  v_existing_role text;
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_target_user_id IS NULL OR p_request_id IS NULL
     OR p_actor_id = p_target_user_id
     OR p_revoke IS NULL
     OR (p_revoke IS FALSE AND (p_admin_role IS NULL OR p_admin_role NOT IN ('co_owner','admin','moderator')))
     OR (p_revoke IS TRUE AND p_admin_role IS NOT NULL)
     OR (p_revoke IS FALSE AND p_admin_role = 'moderator' AND p_role_assignment IS TRUE)
     OR p_membership_approval IS NULL OR p_role_assignment IS NULL
     OR p_content_moderation IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle admin assignment request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT admin_role, role_assignment
    INTO v_actor_role, v_actor_can_assign
  FROM public.community_admin_assignments
  WHERE community_id = p_community_id
    AND user_id = p_actor_id
    AND revoked_at IS NULL
  FOR UPDATE;

  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner','co_owner','admin') THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_actor_id
      AND membership_status = 'active'
  ) THEN
    RETURN false;
  END IF;
  IF v_actor_role IN ('co_owner','admin') AND v_actor_can_assign IS NOT TRUE THEN
    RETURN false;
  END IF;

  SELECT action,target_user_id,admin_role
    INTO v_existing_action,v_existing_target,v_existing_role
  FROM public.community_admin_audit
  WHERE community_id = p_community_id
    AND actor_id = p_actor_id
    AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing_target = p_target_user_id
       AND v_existing_action = CASE WHEN p_revoke THEN 'role_revoked' ELSE 'role_assigned' END
       AND (p_revoke OR v_existing_role = p_admin_role) THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'Circle admin request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  IF NOT p_revoke AND NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_target_user_id
      AND membership_status = 'active'
  ) THEN
    RETURN false;
  END IF;

  SELECT admin_role INTO v_target_role
  FROM public.community_admin_assignments
  WHERE community_id = p_community_id
    AND user_id = p_target_user_id
    AND revoked_at IS NULL
  FOR UPDATE;

  -- Co-Owners can manage Admins and Moderators only. Owner can also manage
  -- Co-Owners. Neither path can remove or demote the Owner.
  IF v_target_role = 'owner' THEN RETURN false; END IF;
  IF v_actor_role = 'co_owner' AND v_target_role = 'co_owner' THEN RETURN false; END IF;
  IF v_actor_role = 'co_owner' AND NOT p_revoke AND p_admin_role = 'co_owner' THEN RETURN false; END IF;
  -- An Admin with the explicit role-assignment capability may manage only
  -- Moderator assignments; it cannot appoint or revoke Admins or Co-Owners.
  IF v_actor_role = 'admin' AND (
    (p_revoke AND v_target_role <> 'moderator') OR
    (NOT p_revoke AND p_admin_role <> 'moderator')
  ) THEN
    RETURN false;
  END IF;

  IF p_revoke THEN
    UPDATE public.community_admin_assignments
    SET revoked_at = now(), revoked_by = p_actor_id
    WHERE community_id = p_community_id
      AND user_id = p_target_user_id
      AND revoked_at IS NULL
      AND admin_role IN ('co_owner','admin','moderator');
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed <> 1 THEN RETURN false; END IF;

    INSERT INTO public.community_admin_audit (
      community_id,actor_id,target_user_id,action,admin_role,metadata,request_id
    ) VALUES (
      p_community_id,p_actor_id,p_target_user_id,'role_revoked',v_target_role,
      jsonb_build_object('actor_role',v_actor_role),p_request_id
    );
    RETURN true;
  END IF;

  IF p_admin_role = 'admin' AND NOT EXISTS (
    SELECT 1 FROM public.community_admin_qualifications
    WHERE community_id = p_community_id
      AND user_id = p_target_user_id
      AND badge_key = 'top_poster'
      AND revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  IF v_target_role IS NULL THEN
    INSERT INTO public.community_admin_assignments (
      community_id,user_id,admin_role,membership_approval,role_assignment,content_moderation,assigned_by
    ) VALUES (
      p_community_id,p_target_user_id,p_admin_role,
      CASE WHEN p_admin_role = 'owner' THEN true ELSE p_membership_approval END,
      CASE WHEN p_admin_role = 'owner' THEN true ELSE p_role_assignment END,
      CASE WHEN p_admin_role = 'owner' THEN true ELSE p_content_moderation END,
      p_actor_id
    );
  ELSE
    UPDATE public.community_admin_assignments
    SET admin_role = p_admin_role,
        membership_approval = p_membership_approval,
        role_assignment = p_role_assignment,
        content_moderation = p_content_moderation,
        assigned_by = p_actor_id,
        assigned_at = now()
    WHERE community_id = p_community_id
      AND user_id = p_target_user_id
      AND revoked_at IS NULL
      AND admin_role <> 'owner';
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed <> 1 THEN RETURN false; END IF;
  END IF;

  INSERT INTO public.community_admin_audit (
    community_id,actor_id,target_user_id,action,admin_role,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_target_user_id,'role_assigned',p_admin_role,
    jsonb_build_object(
      'actor_role',v_actor_role,
      'membership_approval',p_membership_approval,
      'role_assignment',p_role_assignment,
      'content_moderation',p_content_moderation
    ),p_request_id
  );

  RETURN true;
END;
$assignment$;

CREATE OR REPLACE FUNCTION public.transfer_community_owner_v1(
  p_community_id text,
  p_actor_id uuid,
  p_target_user_id uuid,
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $transfer$
DECLARE
  v_actor_role text;
  v_existing_target uuid;
  v_existing_action text;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  user_id uuid,
  admin_role text,
  membership_approval boolean,
  role_assignment boolean,
  content_moderation boolean,
  assigned_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle admin list request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
  ) AND NOT EXISTS (
    -- The current active steward can inspect the separate admin roster while
    -- bootstrapping the first Owner, but cannot assign or revoke admin roles.
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_actor_id
      AND membership_status = 'active'
      AND role = 'steward'
  ) THEN
    RAISE EXCEPTION 'Circle admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT a.user_id,a.admin_role,a.membership_approval,a.role_assignment,
         a.content_moderation,a.assigned_at
  FROM public.community_admin_assignments AS a
  WHERE a.community_id = p_community_id AND a.revoked_at IS NULL
  ORDER BY CASE a.admin_role
    WHEN 'owner' THEN 1 WHEN 'co_owner' THEN 2 WHEN 'admin' THEN 3 ELSE 4 END,
    a.assigned_at ASC;
END;
$list$;

REVOKE ALL ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.transfer_community_owner_v1(text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_community_owner_v1(text,uuid,uuid,uuid) TO service_role;

COMMIT;

     OR p_actor_id IS NULL OR p_target_user_id IS NULL
     OR p_actor_id = p_target_user_id OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle owner transfer request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id = p_community_id AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT action,target_user_id INTO v_existing_action,v_existing_target
  FROM public.community_admin_audit
  WHERE community_id = p_community_id AND actor_id = p_actor_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing_action = 'owner_transferred' AND v_existing_target = p_target_user_id THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'Circle owner transfer request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  SELECT assignment.admin_role INTO v_actor_role
  FROM public.community_admin_assignments AS assignment
  JOIN public.community_members AS membership
    ON membership.community_id = assignment.community_id
   AND membership.user_id = assignment.user_id
   AND membership.membership_status = 'active'
  WHERE assignment.community_id = p_community_id
    AND assignment.user_id = p_actor_id
    AND assignment.revoked_at IS NULL
  FOR UPDATE OF assignment;

  IF v_actor_role IS DISTINCT FROM 'owner' THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_target_user_id
      AND membership_status = 'active'
  ) THEN
    RETURN false;
  END IF;

  -- Retire the old Owner first so the partial unique owner index remains valid.
  UPDATE public.community_admin_assignments
  SET revoked_at = now(), revoked_by = p_actor_id
  WHERE community_id = p_community_id
    AND user_id = p_actor_id
    AND admin_role = 'owner'
    AND revoked_at IS NULL;

  UPDATE public.community_admin_assignments
  SET admin_role = 'owner',
      membership_approval = true,
      role_assignment = true,
      content_moderation = true,
      assigned_by = p_actor_id,
      assigned_at = now(),
      revoked_at = NULL,
      revoked_by = NULL
  WHERE community_id = p_community_id
    AND user_id = p_target_user_id
    AND revoked_at IS NULL;

  IF NOT FOUND THEN
    INSERT INTO public.community_admin_assignments (
      community_id,user_id,admin_role,membership_approval,role_assignment,content_moderation,assigned_by
    ) VALUES (p_community_id,p_target_user_id,'owner',true,true,true,p_actor_id);
  END IF;

  INSERT INTO public.community_admin_audit (
    community_id,actor_id,target_user_id,action,admin_role,metadata,request_id
  ) VALUES (
    p_community_id,p_actor_id,p_target_user_id,'owner_transferred','owner',
    jsonb_build_object('stewardship_changed',false),p_request_id
  );
  RETURN true;
END;
$transfer$;

-- Extend existing Circle approval/settings/charter operations to the new
-- administrative hierarchy without changing membership role values.
CREATE OR REPLACE FUNCTION public.approve_community_member_v1(
  p_community_id text,
  p_actor_id uuid,
  p_member_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $approve$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  user_id uuid,
  admin_role text,
  membership_approval boolean,
  role_assignment boolean,
  content_moderation boolean,
  assigned_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle admin list request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Circle admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT a.user_id,a.admin_role,a.membership_approval,a.role_assignment,
         a.content_moderation,a.assigned_at
  FROM public.community_admin_assignments AS a
  WHERE a.community_id = p_community_id AND a.revoked_at IS NULL
  ORDER BY CASE a.admin_role
    WHEN 'owner' THEN 1 WHEN 'co_owner' THEN 2 WHEN 'admin' THEN 3 ELSE 4 END,
    a.assigned_at ASC;
END;
$list$;

REVOKE ALL ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) TO service_role;

COMMIT;

     OR p_actor_id IS NULL OR p_member_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle approval request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_actor_id
      AND membership_status = 'active'
      AND role IN ('steward','curator')
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
      AND assignment.membership_approval = true
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.community_members
  SET membership_status = 'active', joined_at = now()
  WHERE community_id = p_community_id
    AND user_id = p_member_id
    AND membership_status = 'pending';
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed = 1 THEN
    UPDATE public.communities
    SET member_count = (
      SELECT count(*)::integer FROM public.community_members
      WHERE community_id = p_community_id AND membership_status = 'active'
    )
    WHERE id = p_community_id;
  END IF;
  RETURN v_changed = 1;
END;
$approve$;

CREATE OR REPLACE FUNCTION public.update_community_charter_v1(
  p_community_id text,
  p_actor_id uuid,
  p_mission text,
  p_scope text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $charter$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  user_id uuid,
  admin_role text,
  membership_approval boolean,
  role_assignment boolean,
  content_moderation boolean,
  assigned_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle admin list request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Circle admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT a.user_id,a.admin_role,a.membership_approval,a.role_assignment,
         a.content_moderation,a.assigned_at
  FROM public.community_admin_assignments AS a
  WHERE a.community_id = p_community_id AND a.revoked_at IS NULL
  ORDER BY CASE a.admin_role
    WHEN 'owner' THEN 1 WHEN 'co_owner' THEN 2 WHEN 'admin' THEN 3 ELSE 4 END,
    a.assigned_at ASC;
END;
$list$;

REVOKE ALL ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) TO service_role;

COMMIT;

     OR p_actor_id IS NULL
     OR p_mission IS NULL OR length(btrim(p_mission)) NOT BETWEEN 1 AND 240
     OR p_scope IS NULL OR length(btrim(p_scope)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'Invalid Circle charter' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities WHERE id = p_community_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_actor_id
      AND membership_status = 'active'
      AND role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner','co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET charter_mission = btrim(p_mission), charter_scope = btrim(p_scope), updated_at = now()
  WHERE id = p_community_id;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$charter$;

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
AS $settings$
DECLARE
  v_changed integer;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  user_id uuid,
  admin_role text,
  membership_approval boolean,
  role_assignment boolean,
  content_moderation boolean,
  assigned_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle admin list request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Circle admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT a.user_id,a.admin_role,a.membership_approval,a.role_assignment,
         a.content_moderation,a.assigned_at
  FROM public.community_admin_assignments AS a
  WHERE a.community_id = p_community_id AND a.revoked_at IS NULL
  ORDER BY CASE a.admin_role
    WHEN 'owner' THEN 1 WHEN 'co_owner' THEN 2 WHEN 'admin' THEN 3 ELSE 4 END,
    a.assigned_at ASC;
END;
$list$;

REVOKE ALL ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) TO service_role;

COMMIT;

     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public','restricted')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_tags IS NOT NULL AND (
    cardinality(p_tags) > 2
    OR array_position(p_tags, NULL) IS NOT NULL
    OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
    OR EXISTS (
      SELECT 1 FROM unnest(p_tags) AS tag
      WHERE tag <> lower(btrim(tag))
         OR tag NOT IN (
           'accountability','ai','art','books','business','career','coding','design',
           'education','finance','fitness','gamedev','health','language','music',
           'parenting','philosophy','productivity','research','science','startups',
           'students','writing'
         )
    )
  ) THEN
    RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.communities WHERE id = p_community_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id
      AND user_id = p_actor_id
      AND membership_status = 'active'
      AND role = 'steward'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.admin_role IN ('owner','co_owner')
      AND assignment.revoked_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name),name),
      description = COALESCE(p_description,description),
      tags = COALESCE(p_tags,tags),
      privacy = COALESCE(p_privacy,privacy),
      updated_at = now()
  WHERE id = p_community_id;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$settings$;

REVOKE ALL ON FUNCTION public.approve_community_member_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.update_community_charter_v1(text,uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.update_community_admin_v1(text,uuid,text,text,text[],text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.approve_community_member_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_community_charter_v1(text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text,uuid,text,text,text[],text) TO service_role;

CREATE OR REPLACE FUNCTION public.list_community_admin_assignments_v1(
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  user_id uuid,
  admin_role text,
  membership_approval boolean,
  role_assignment boolean,
  content_moderation boolean,
  assigned_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list$
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle admin list request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_admin_assignments AS assignment
    JOIN public.community_members AS membership
      ON membership.community_id = assignment.community_id
     AND membership.user_id = assignment.user_id
     AND membership.membership_status = 'active'
    WHERE assignment.community_id = p_community_id
      AND assignment.user_id = p_actor_id
      AND assignment.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Circle admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT a.user_id,a.admin_role,a.membership_approval,a.role_assignment,
         a.content_moderation,a.assigned_at
  FROM public.community_admin_assignments AS a
  WHERE a.community_id = p_community_id AND a.revoked_at IS NULL
  ORDER BY CASE a.admin_role
    WHEN 'owner' THEN 1 WHEN 'co_owner' THEN 2 WHEN 'admin' THEN 3 ELSE 4 END,
    a.assigned_at ASC;
END;
$list$;

REVOKE ALL ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_community_owner_v1(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_admin_assignment_v1(text,uuid,uuid,text,boolean,boolean,boolean,boolean,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_admin_assignments_v1(text,uuid) TO service_role;

COMMIT;
