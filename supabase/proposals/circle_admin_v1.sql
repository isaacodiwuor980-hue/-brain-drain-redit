-- PROPOSAL ONLY. Do not apply this file to any project.
--
-- Phase 4 (Circles) needs three server capabilities that do not exist yet. The
-- UI is built so that each one degrades to a written reason instead of a dead
-- control, and this file records the shape those endpoints should take so the
-- gap is reviewable rather than implied. Nothing here is wired into the app.
--
-- What already exists and is NOT redefined here:
--   * public.communities (id, name, description, tags, privacy, category, ...)
--   * PATCH /api/communities/:id/charter  -> RPC update_community_charter_v1
--   * RPCs for join / leave / approve / set role / transfer stewardship
--
-- 1) Circle settings (UI: Circle settings -> Basic info / Privacy, and the Tags
--    tab). One function for one endpoint (PATCH /api/communities/:id/settings),
--    with NULL meaning "leave this field alone" so the client can send a single
--    field without clobbering the rest.
--
--    The actor is passed explicitly and must match the row's steward; the route
--    re-checks stewardship too, but the function must not depend on that.
CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id uuid,
  p_actor_id text,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid text := (SELECT auth.uid())::text;
BEGIN
  IF v_uid IS NULL OR p_actor_id IS NULL OR v_uid <> p_actor_id THEN
    RETURN false;
  END IF;

  IF p_name IS NOT NULL AND (length(btrim(p_name)) < 3 OR length(btrim(p_name)) > 60) THEN
    RETURN false;
  END IF;
  IF p_description IS NOT NULL AND length(p_description) > 2000 THEN
    RETURN false;
  END IF;
  -- Curated taxonomy cap. The vocabulary itself lives in lib/circle-admin.ts and
  -- is validated before the call; this is the last line of defence.
  IF p_tags IS NOT NULL AND coalesce(array_length(p_tags, 1), 0) > 2 THEN
    RETURN false;
  END IF;
  -- private is refused: invite-only access needs a verified invitation workflow.
  IF p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted') THEN
    RETURN false;
  END IF;

  UPDATE public.communities
     SET name = COALESCE(btrim(p_name), name),
         description = COALESCE(p_description, description),
         tags = COALESCE(p_tags, tags),
         privacy = COALESCE(p_privacy, privacy),
         updated_at = now()
   WHERE id = p_community_id
     AND created_by = p_actor_id;

  RETURN FOUND;
END;
$$;

-- 2) Circle rules (UI: Circle settings -> Manage discussion).
--    Rules must be their own ordered, authored rows; a JSON blob on the Circle
--    would make review impossible to audit. Deliberately NOT created: this is a
--    proposal, and the review workflow it feeds does not exist.
--
-- CREATE TABLE public.community_rules (
--   community_id uuid NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
--   position integer NOT NULL CHECK (position >= 1 AND position <= 20),
--   title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
--   detail text NOT NULL CHECK (length(detail) <= 600),
--   author_id text NOT NULL,
--   created_at timestamptz NOT NULL DEFAULT now(),
--   updated_at timestamptz NOT NULL DEFAULT now(),
--   PRIMARY KEY (community_id, position)
-- );
--
-- Grants for the function above would follow the existing pattern: EXECUTE
-- only to `authenticated`, with `anon` revoked, plus a live authorization test
-- against two real accounts before the shared Circles gate is opened.
