-- PROPOSAL ONLY — do not apply.
--
-- Item I: Per-field audience enforcement backed by verified relationships and
-- Circle membership. Revokes all direct client table grants; enforces visibility
-- server-side through SECURITY DEFINER helpers.

BEGIN;

CREATE TABLE IF NOT EXISTS public.post_field_audiences_v1 (
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  field_key text NOT NULL CHECK (field_key IN ('body', 'evidence', 'attachments', 'circle_context', 'metrics')),
  audience text NOT NULL CHECK (audience IN ('public', 'followers', 'circle_members', 'only_me')),
  circle_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, field_key),
  CHECK ((audience <> 'circle_members') OR (circle_id IS NOT NULL AND length(btrim(circle_id)) > 0))
);

REVOKE ALL ON TABLE public.post_field_audiences_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.post_field_audiences_v1 ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.set_post_field_audience_v1(
  p_post_id text,
  p_actor_id uuid,
  p_field_key text,
  p_audience text,
  p_circle_id text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF p_post_id IS NULL OR p_actor_id IS NULL
     OR p_field_key NOT IN ('body', 'evidence', 'attachments', 'circle_context', 'metrics')
     OR p_audience NOT IN ('public', 'followers', 'circle_members', 'only_me')
     OR (p_audience = 'circle_members' AND length(btrim(coalesce(p_circle_id, ''))) = 0) THEN
    RAISE EXCEPTION 'Invalid field audience setting' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.posts WHERE id = p_post_id AND user_id = p_actor_id) THEN
    RAISE EXCEPTION 'Only the post author can change per-field audience' USING ERRCODE = '42501';
  END IF;

  IF p_audience = 'circle_members' AND NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = btrim(p_circle_id)
      AND user_id = p_actor_id
      AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required for Circle field audience' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.post_field_audiences_v1 (post_id, field_key, audience, circle_id, updated_at)
  VALUES (p_post_id, p_field_key, p_audience, CASE WHEN p_audience = 'circle_members' THEN btrim(p_circle_id) ELSE NULL END, now())
  ON CONFLICT (post_id, field_key) DO UPDATE
    SET audience = EXCLUDED.audience,
        circle_id = EXCLUDED.circle_id,
        updated_at = now();

  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.can_view_post_field_v1(
  p_post_id text,
  p_field_key text,
  p_viewer_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_author_id uuid;
  v_rule public.post_field_audiences_v1%ROWTYPE;
BEGIN
  SELECT user_id INTO v_author_id FROM public.posts WHERE id = p_post_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_viewer_id IS NOT NULL AND v_author_id = p_viewer_id THEN RETURN true; END IF;

  IF p_viewer_id IS NOT NULL AND to_regclass('public.user_blocks') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.user_blocks AS ub
      WHERE (ub.blocker_id = v_author_id AND ub.blocked_id = p_viewer_id)
         OR (ub.blocker_id = p_viewer_id AND ub.blocked_id = v_author_id)
    ) THEN
      RETURN false;
    END IF;
  END IF;

  SELECT * INTO v_rule FROM public.post_field_audiences_v1
  WHERE post_id = p_post_id AND field_key = p_field_key;
  IF NOT FOUND THEN RETURN true; END IF;

  IF v_rule.audience = 'public' THEN RETURN true; END IF;
  IF p_viewer_id IS NULL THEN RETURN false; END IF;
  IF v_rule.audience = 'only_me' THEN RETURN false; END IF;

  IF v_rule.audience = 'followers' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.user_follows
      WHERE follower_id = p_viewer_id AND following_id = v_author_id
    );
  END IF;

  IF v_rule.audience = 'circle_members' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.community_members
      WHERE community_id = v_rule.circle_id
        AND user_id = p_viewer_id
        AND membership_status = 'active'
    );
  END IF;

  RETURN false;
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_post_field_audience_v1(text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_view_post_field_v1(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_post_field_audience_v1(text, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.can_view_post_field_v1(text, text, uuid) TO service_role;

COMMIT;
