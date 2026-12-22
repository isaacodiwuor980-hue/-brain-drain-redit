-- PROPOSAL ONLY — do not apply.
--
-- Cross-device saved posts. Today "Saved" is a device-local list; this proposal
-- gives it an owner-scoped table so a bookmark follows the account, with the
-- device list kept as the offline copy the client already has.
--
-- Design notes:
--   * one row per (owner, post): saving twice is not an error, and the first
--     saved_at is preserved so list ordering is stable;
--   * both reads and writes go through SECURITY DEFINER functions because the
--     table is revoked from anon/authenticated/service_role, which means the REST
--     surface cannot reach it even with a service key;
--   * deleting a post removes the bookmarks (ON DELETE CASCADE) — no dangling
--     entries pointing at content nobody can read.
--
-- Acceptance tests: api-server/src/routes/saved-posts.migration.test.ts

BEGIN;

CREATE TABLE IF NOT EXISTS public.saved_posts_v1 (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, post_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_posts_owner_saved_v1
  ON public.saved_posts_v1 (owner_id, saved_at DESC, post_id);

ALTER TABLE public.saved_posts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.saved_posts_v1 FROM PUBLIC, anon, authenticated, service_role;

-- ── Save / unsave ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_saved_post_v1(
  p_owner uuid,
  p_post_id text,
  p_saved boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $set_saved$
DECLARE
  v_saved_at timestamptz;
  v_existed boolean := false;
BEGIN
  IF p_owner IS NULL OR p_saved IS NULL
     OR p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'invalid saved-post request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS auth_user
    WHERE auth_user.id = p_owner
      AND auth_user.deleted_at IS NULL
      AND (auth_user.banned_until IS NULL OR auth_user.banned_until <= now())
  ) THEN
    RAISE EXCEPTION 'owner is not an active Auth user' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.posts AS post WHERE post.id = p_post_id) THEN
    RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_saved THEN
    SELECT saved.saved_at INTO v_saved_at
    FROM public.saved_posts_v1 AS saved
    WHERE saved.owner_id = p_owner AND saved.post_id = p_post_id;

    IF FOUND THEN
      v_existed := true;
    ELSE
      INSERT INTO public.saved_posts_v1(owner_id, post_id)
      VALUES (p_owner, p_post_id)
      RETURNING saved_at INTO v_saved_at;
    END IF;
  ELSE
    DELETE FROM public.saved_posts_v1 AS saved
    WHERE saved.owner_id = p_owner AND saved.post_id = p_post_id;
    v_saved_at := NULL;
  END IF;

  RETURN jsonb_build_object(
    'post_id', p_post_id,
    'saved', p_saved,
    'saved_at', v_saved_at,
    'unchanged', v_existed OR (NOT p_saved AND v_saved_at IS NULL)
  );
END;
$set_saved$;

-- ── List ────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_saved_posts_v1(
  p_owner uuid,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list_saved$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_rows jsonb;
BEGIN
  IF p_owner IS NULL THEN
    RAISE EXCEPTION 'owner is required' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(entry) ORDER BY entry.saved_at DESC, entry.post_id), '[]'::jsonb)
    INTO v_rows
  FROM (
    SELECT saved.post_id, saved.saved_at
    FROM public.saved_posts_v1 AS saved
    WHERE saved.owner_id = p_owner
    ORDER BY saved.saved_at DESC, saved.post_id
    LIMIT v_limit
  ) AS entry;

  RETURN v_rows;
END;
$list_saved$;

REVOKE ALL ON FUNCTION public.set_saved_post_v1(uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_saved_posts_v1(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
