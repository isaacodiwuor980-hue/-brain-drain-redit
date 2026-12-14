-- PROPOSAL ONLY: server-owned moderator decisions with immutable audit history.
-- Do not apply until primary/staging schema reconciliation, backup/restore,
-- moderator allow-list ownership and the real Auth acceptance gates pass.
-- The route is independently hard-gated off in source and by runtime config.

BEGIN;

CREATE TABLE IF NOT EXISTS public.post_moderation_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  -- Auth-user deletion anonymizes the actor reference without blocking erasure.
  moderator_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  previous_status text NOT NULL CHECK (previous_status IN ('pending', 'visible', 'hidden', 'deleted')),
  new_status text NOT NULL CHECK (new_status IN ('visible', 'hidden', 'deleted')),
  reason_code text NOT NULL CHECK (reason_code ~ '^[a-z][a-z0-9_]{0,79}$'),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_moderation_decisions_actor_request_v1_unique
    UNIQUE (moderator_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_post_moderation_decisions_post_created_v1
  ON public.post_moderation_decisions (post_id, created_at DESC, id DESC);

ALTER TABLE public.post_moderation_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_moderation_decisions
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.decide_post_moderation_v1(
  p_post_id text,
  p_moderator_id uuid,
  p_status text,
  p_reason_code text,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $moderation_decision$
DECLARE
  v_previous_status text;
  v_existing public.post_moderation_decisions%ROWTYPE;
  v_inserted public.post_moderation_decisions%ROWTYPE;
BEGIN
  IF p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_moderator_id IS NULL
     OR p_request_id IS NULL
     OR p_status IS NULL OR p_status NOT IN ('visible', 'hidden', 'deleted')
     OR p_reason_code IS NULL OR p_reason_code !~ '^[a-z][a-z0-9_]{0,79}$' THEN
    RAISE EXCEPTION 'invalid moderator decision' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users AS auth_user
    WHERE auth_user.id = p_moderator_id
      AND auth_user.deleted_at IS NULL
      AND (auth_user.banned_until IS NULL OR auth_user.banned_until <= now())
      AND auth_user.is_anonymous IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'moderator is not an active Auth user' USING ERRCODE = '42501';
  END IF;

  -- Lock the target state first. Concurrent requests for the same post then
  -- serialize before re-checking the per-moderator idempotency receipt.
  SELECT moderation.status
    INTO v_previous_status
  FROM public.post_moderation_state AS moderation
  WHERE moderation.post_id = p_post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'post moderation state not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT decision.*
    INTO v_existing
  FROM public.post_moderation_decisions AS decision
  WHERE decision.moderator_id = p_moderator_id
    AND decision.request_id = p_request_id;

  IF FOUND THEN
    IF v_existing.post_id <> p_post_id
       OR v_existing.new_status <> p_status
       OR v_existing.reason_code <> p_reason_code THEN
      RAISE EXCEPTION 'moderation request id already used with different input'
        USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'post_id', v_existing.post_id,
      'previous_status', v_existing.previous_status,
      'status', v_existing.new_status,
      'reason_code', v_existing.reason_code,
      'created_at', v_existing.created_at,
      'replayed', true
    );
  END IF;

  UPDATE public.post_moderation_state
  SET status = p_status,
      decided_by = p_moderator_id,
      reason_code = p_reason_code,
      updated_at = now()
  WHERE post_id = p_post_id;

  INSERT INTO public.post_moderation_decisions (
    post_id, moderator_id, previous_status, new_status, reason_code, request_id
  ) VALUES (
    p_post_id, p_moderator_id, v_previous_status, p_status, p_reason_code, p_request_id
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'post_id', v_inserted.post_id,
    'previous_status', v_inserted.previous_status,
    'status', v_inserted.new_status,
    'reason_code', v_inserted.reason_code,
    'created_at', v_inserted.created_at,
    'replayed', false
  );
END;
$moderation_decision$;

REVOKE ALL ON FUNCTION public.decide_post_moderation_v1(text, uuid, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decide_post_moderation_v1(text, uuid, text, text, uuid)
  TO service_role;

COMMIT;
