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
-- 1) Rename + re-describe a Circle (UI: Circle settings -> Basic info).
--    Server must re-check stewardship itself; the steward id lives on the row.
CREATE OR REPLACE FUNCTION public.update_community_details_v1(
  p_community_id uuid,
  p_name text,
  p_description text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid text := (SELECT auth.uid())::text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  IF p_name IS NULL OR length(btrim(p_name)) < 3 OR length(btrim(p_name)) > 80 THEN
    RETURN false;
  END IF;
  IF p_description IS NULL OR length(p_description) > 600 THEN
    RETURN false;
  END IF;
  UPDATE public.communities
     SET name = btrim(p_name),
         description = btrim(p_description),
         updated_at = now()
   WHERE id = p_community_id
     AND created_by = v_uid;
  RETURN FOUND;
END;
$$;

-- 2) Curated tags, max 2 (UI: Circle admin -> Tags).
--    Validation is repeated server-side; the client cap is a UX affordance only.
CREATE OR REPLACE FUNCTION public.update_community_tags_v1(
  p_community_id uuid,
  p_tags text[]
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid text := (SELECT auth.uid())::text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  IF p_tags IS NULL OR array_length(p_tags, 1) > 2 THEN
    RETURN false;
  END IF;
  UPDATE public.communities
     SET tags = p_tags,
         updated_at = now()
   WHERE id = p_community_id
     AND created_by = v_uid;
  RETURN FOUND;
END;
$$;

-- 3) Circle rules (UI: Circle settings -> Manage discussion).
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
-- Grants for the two functions above would follow the existing pattern: EXECUTE
-- only to `authenticated`, with `anon` revoked, plus a live authorization test
-- against two real accounts before the shared Circles gate is opened.
