-- PROPOSAL ONLY — do not apply.
--
-- Shared Circles: membership, roles, charter and settings (items G and H).
--
-- This is the storage half of the gate-frozen feature. It is written now so the
-- gate has something concrete behind it, and so the rules are reviewable before
-- anyone flips `sharedCircles`.
--
-- Rules encoded here:
--   * a Circle has exactly one owner; ownership cannot be granted by someone who
--     is not already the owner;
--   * joining is a request, not an immediate membership — a moderator decides;
--   * a request is idempotent (re-requesting does not create a second row) and a
--     removed member cannot silently walk back in;
--   * only owners and moderators decide requests or edit the charter/settings;
--   * the owner cannot be removed or demoted by a moderator;
--   * every write is scoped to the acting uid supplied by the server, never a
--     client-chosen actor.
--
-- Acceptance tests:
--   api-server/src/routes/shared-circles.migration.test.ts

BEGIN;

CREATE TABLE IF NOT EXISTS public.circle_members_v1 (
  circle_id text NOT NULL CHECK (length(circle_id) BETWEEN 1 AND 120),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'moderator', 'member')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'removed', 'rejected')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  PRIMARY KEY (circle_id, owner_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_circle_members_v1_single_owner
  ON public.circle_members_v1 (circle_id)
  WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS public.circle_charters_v1 (
  circle_id text PRIMARY KEY CHECK (length(circle_id) BETWEEN 1 AND 120),
  charter text NOT NULL CHECK (length(charter) BETWEEN 1 AND 2000),
  updated_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.circle_settings_v1 (
  circle_id text PRIMARY KEY CHECK (length(circle_id) BETWEEN 1 AND 120),
  join_policy text NOT NULL DEFAULT 'request' CHECK (join_policy IN ('request', 'invite')),
  post_policy text NOT NULL DEFAULT 'members' CHECK (post_policy IN ('members', 'moderators')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.circle_members_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.circle_charters_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.circle_settings_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.circle_members_v1, public.circle_charters_v1, public.circle_settings_v1
  FROM PUBLIC, anon, authenticated, service_role;

-- ── Internal role lookup ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.circle_role_v1(p_circle text, p_actor uuid)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $role$
  SELECT COALESCE(
           (SELECT role FROM public.circle_members_v1
             WHERE circle_id = p_circle AND owner_id = p_actor AND status = 'active'),
           'none'
         );
$role$;

-- ── Create the Circle (owner + charter + settings in one transaction) ───────
CREATE OR REPLACE FUNCTION public.create_shared_circle_v1(
  p_circle text,
  p_actor uuid,
  p_charter text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $create$
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_actor) THEN
    RAISE EXCEPTION 'unknown actor' USING ERRCODE = '42501';
  END IF;
  IF p_circle IS NULL OR length(p_circle) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid circle' USING ERRCODE = '22023';
  END IF;
  IF p_charter IS NULL OR length(p_charter) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'invalid charter' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.circle_members_v1 WHERE circle_id = p_circle AND role = 'owner') THEN
    RAISE EXCEPTION 'circle already has an owner' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.circle_members_v1 (circle_id, owner_id, role, status, decided_at)
  VALUES (p_circle, p_actor, 'owner', 'active', now());

  INSERT INTO public.circle_charters_v1 (circle_id, charter, updated_by)
  VALUES (p_circle, p_charter, p_actor);

  INSERT INTO public.circle_settings_v1 (circle_id)
  VALUES (p_circle)
  ON CONFLICT (circle_id) DO NOTHING;

  RETURN jsonb_build_object('circle_id', p_circle, 'role', 'owner', 'status', 'active');
END;
$create$;

-- ── Join request ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.request_circle_join_v1(p_circle text, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $join$
DECLARE
  v_row public.circle_members_v1%ROWTYPE;
  v_policy text;
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_actor) THEN
    RAISE EXCEPTION 'unknown actor' USING ERRCODE = '42501';
  END IF;

  SELECT join_policy INTO v_policy FROM public.circle_settings_v1 WHERE circle_id = p_circle;
  IF v_policy IS NULL THEN
    RAISE EXCEPTION 'unknown circle' USING ERRCODE = 'P0002';
  END IF;
  IF v_policy = 'invite' THEN
    RAISE EXCEPTION 'this circle is invite only' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.circle_members_v1
   WHERE circle_id = p_circle AND owner_id = p_actor
   FOR UPDATE;

  IF FOUND AND v_row.status IN ('active', 'pending') THEN
    RETURN jsonb_build_object('status', v_row.status, 'role', v_row.role, 'unchanged', true);
  END IF;
  IF FOUND AND v_row.status = 'removed' THEN
    RAISE EXCEPTION 'removed members cannot re-request' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.circle_members_v1 (circle_id, owner_id, role, status, requested_at, decided_at)
  VALUES (p_circle, p_actor, 'member', 'pending', now(), NULL)
  ON CONFLICT (circle_id, owner_id) DO UPDATE
    SET status = 'pending',
        role = 'member',
        requested_at = now(),
        decided_at = NULL
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('status', v_row.status, 'role', v_row.role, 'unchanged', false);
END;
$join$;

-- ── Decide a request ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.decide_circle_join_v1(
  p_circle text,
  p_actor uuid,
  p_member uuid,
  p_approve boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $decide$
DECLARE
  v_role text := public.circle_role_v1(p_circle, p_actor);
  v_row public.circle_members_v1%ROWTYPE;
BEGIN
  IF v_role NOT IN ('owner', 'moderator') THEN
    RAISE EXCEPTION 'only owners and moderators decide requests' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.circle_members_v1
   WHERE circle_id = p_circle AND owner_id = p_member
   FOR UPDATE;

  IF NOT FOUND OR v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'no pending request' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.role = 'owner' THEN
    RAISE EXCEPTION 'the owner is not a request' USING ERRCODE = '42501';
  END IF;

  UPDATE public.circle_members_v1
     SET status = CASE WHEN p_approve THEN 'active' ELSE 'rejected' END,
         decided_at = now()
   WHERE circle_id = p_circle AND owner_id = p_member
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('status', v_row.status, 'role', v_row.role);
END;
$decide$;

-- ── Roles ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_circle_role_v1(
  p_circle text,
  p_actor uuid,
  p_member uuid,
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $setrole$
DECLARE
  v_actor_role text := public.circle_role_v1(p_circle, p_actor);
  v_row public.circle_members_v1%ROWTYPE;
BEGIN
  IF v_actor_role <> 'owner' THEN
    RAISE EXCEPTION 'only the owner changes roles' USING ERRCODE = '42501';
  END IF;
  IF p_role NOT IN ('moderator', 'member') THEN
    RAISE EXCEPTION 'unsupported role' USING ERRCODE = '22023';
  END IF;
  IF p_member = p_actor THEN
    RAISE EXCEPTION 'the owner cannot change their own role' USING ERRCODE = '42501';
  END IF;

  UPDATE public.circle_members_v1
     SET role = p_role
   WHERE circle_id = p_circle AND owner_id = p_member AND status = 'active'
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not an active member' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('role', v_row.role, 'status', v_row.status);
END;
$setrole$;

-- ── Charter and settings (item H) ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.update_circle_charter_v1(
  p_circle text,
  p_actor uuid,
  p_charter text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $charter$
DECLARE
  v_row public.circle_charters_v1%ROWTYPE;
BEGIN
  IF public.circle_role_v1(p_circle, p_actor) NOT IN ('owner', 'moderator') THEN
    RAISE EXCEPTION 'only owners and moderators edit the charter' USING ERRCODE = '42501';
  END IF;
  IF p_charter IS NULL OR length(p_charter) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'invalid charter' USING ERRCODE = '22023';
  END IF;

  UPDATE public.circle_charters_v1
     SET charter = p_charter, updated_by = p_actor, updated_at = now()
   WHERE circle_id = p_circle
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown circle' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('charter', v_row.charter, 'updated_at', v_row.updated_at);
END;
$charter$;

CREATE OR REPLACE FUNCTION public.update_circle_settings_v1(
  p_circle text,
  p_actor uuid,
  p_join_policy text,
  p_post_policy text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $settings$
DECLARE
  v_row public.circle_settings_v1%ROWTYPE;
BEGIN
  IF public.circle_role_v1(p_circle, p_actor) NOT IN ('owner', 'moderator') THEN
    RAISE EXCEPTION 'only owners and moderators change settings' USING ERRCODE = '42501';
  END IF;

  UPDATE public.circle_settings_v1
     SET join_policy = p_join_policy,
         post_policy = p_post_policy,
         updated_at = now()
   WHERE circle_id = p_circle
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown circle' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'join_policy', v_row.join_policy,
    'post_policy', v_row.post_policy,
    'updated_at', v_row.updated_at
  );
END;
$settings$;

-- ── Reader view ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.circle_overview_v1(p_circle text, p_viewer uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $overview$
DECLARE
  v_role text := public.circle_role_v1(p_circle, p_viewer);
  v_charter text;
  v_members jsonb;
BEGIN
  SELECT charter INTO v_charter FROM public.circle_charters_v1 WHERE circle_id = p_circle;

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('owner_id', m.owner_id, 'role', m.role) ORDER BY m.role, m.owner_id
           ),
           '[]'::jsonb
         )
    INTO v_members
    FROM public.circle_members_v1 AS m
   WHERE m.circle_id = p_circle AND m.status = 'active';

  RETURN jsonb_build_object(
    'circle_id', p_circle,
    'charter', v_charter,
    'viewer_role', v_role,
    'can_moderate', v_role IN ('owner', 'moderator'),
    'members', v_members
  );
END;
$overview$;

REVOKE ALL ON FUNCTION public.circle_role_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_shared_circle_v1(text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.request_circle_join_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.decide_circle_join_v1(text, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_circle_role_v1(text, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_circle_charter_v1(text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_circle_settings_v1(text, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.circle_overview_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
