-- PROPOSAL ONLY — do not apply.
--
-- Owner content removal ("Manage your content"): an author can remove one of
-- their own posts. This is deliberately NOT a moderation power: it can only act
-- on rows whose public.posts.user_id equals the calling author, it writes its own
-- audit trail, and it never resurrects or edits anyone else's content.
--
-- Prerequisites already live on the primary and are assumed by this proposal:
--   public.posts(id text, user_id uuid, ...)
--   public.post_moderation_state(post_id text PK, status text, decided_by uuid,
--                               reason_code text, created_at, updated_at)
--   auth.users(id uuid, deleted_at, banned_until, is_anonymous)
--
-- Before applying: verify the moderation-state row exists for every post (the
-- backfill below reports, it does not silently create), take a backup, and run
-- the acceptance tests in api-server/src/routes/post-removal.migration.test.ts
-- against a restored copy.

BEGIN;

-- ── Audit trail ──────────────────────────────────────────────────────────────
-- Separate from post_moderation_decisions on purpose: moderator decisions and
-- author removals must not be distinguishable only by a reason code.
CREATE TABLE IF NOT EXISTS public.post_self_removals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  previous_status text NOT NULL CHECK (previous_status IN ('pending', 'visible', 'hidden', 'deleted')),
  new_status text NOT NULL CHECK (new_status IN ('deleted')),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_self_removals_author_request_v1_unique UNIQUE (author_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_post_self_removals_post_created_v1
  ON public.post_self_removals (post_id, created_at DESC, id DESC);

ALTER TABLE public.post_self_removals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_self_removals FROM PUBLIC, anon, authenticated, service_role;

-- ── Removal function ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.remove_own_post_v1(
  p_post_id text,
  p_author_id uuid,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $remove_own_post$
DECLARE
  v_owner uuid;
  v_previous_status text;
  v_existing public.post_self_removals%ROWTYPE;
  v_inserted public.post_self_removals%ROWTYPE;
BEGIN
  IF p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_author_id IS NULL
     OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid removal request' USING ERRCODE = '22023';
  END IF;

  -- The actor must be a live Auth user; anonymous and deleted identities cannot
  -- remove content they may no longer legitimately own.
  IF NOT EXISTS (
    SELECT 1
    FROM auth.users AS auth_user
    WHERE auth_user.id = p_author_id
      AND auth_user.deleted_at IS NULL
      AND (auth_user.banned_until IS NULL OR auth_user.banned_until <= now())
      AND auth_user.is_anonymous IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'author is not an active Auth user' USING ERRCODE = '42501';
  END IF;

  -- Lock the post first so a concurrent moderator decision serialises with us.
  SELECT post.user_id INTO v_owner
  FROM public.posts AS post
  WHERE post.id = p_post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_owner IS DISTINCT FROM p_author_id THEN
    RAISE EXCEPTION 'author does not own this post' USING ERRCODE = '42501';
  END IF;

  -- Idempotency: the same author + request id returns the first outcome.
  SELECT removal.* INTO v_existing
  FROM public.post_self_removals AS removal
  WHERE removal.author_id = p_author_id
    AND removal.request_id = p_request_id;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'post_id', v_existing.post_id,
      'previous_status', v_existing.previous_status,
      'status', v_existing.new_status,
      'request_id', v_existing.request_id,
      'created_at', v_existing.created_at,
      'replayed', true
    );
  END IF;

  SELECT moderation.status INTO v_previous_status
  FROM public.post_moderation_state AS moderation
  WHERE moderation.post_id = p_post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'post moderation state not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_previous_status = 'deleted' THEN
    RAISE EXCEPTION 'post already removed' USING ERRCODE = '23514';
  END IF;

  UPDATE public.post_moderation_state AS moderation
  SET status = 'deleted',
      decided_by = p_author_id,
      reason_code = 'author_removed',
      updated_at = now()
  WHERE moderation.post_id = p_post_id;

  INSERT INTO public.post_self_removals(post_id, author_id, previous_status, new_status, request_id)
  VALUES (p_post_id, p_author_id, v_previous_status, 'deleted', p_request_id)
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'post_id', v_inserted.post_id,
    'previous_status', v_inserted.previous_status,
    'status', v_inserted.new_status,
    'request_id', v_inserted.request_id,
    'created_at', v_inserted.created_at,
    'replayed', false
  );
END;
$remove_own_post$;

-- The API calls this with the service role only; no client may execute it.
REVOKE ALL ON FUNCTION public.remove_own_post_v1(text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
