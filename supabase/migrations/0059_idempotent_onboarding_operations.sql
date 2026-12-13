-- Idempotent onboarding transitions.
-- Migration 0043 made the profile write and onboarding revision one transaction,
-- but an HTTP response lost after commit could only be reported as a stale
-- revision. This migration adds a caller-scoped operation receipt and makes
-- the versioned receipt-backed RPC the only service-role step writer.
--
-- Existing onboarding rows, scratch data, profile fields and revisions are
-- preserved. No reset/backfill of user data is performed.

CREATE TABLE IF NOT EXISTS public.onboarding_operations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  next_step text NOT NULL CHECK (next_step IN ('interests','personality','experts','done')),
  scratch jsonb NOT NULL CHECK (jsonb_typeof(scratch) = 'object'),
  result_payload jsonb NOT NULL CHECK (jsonb_typeof(result_payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
);

ALTER TABLE public.onboarding_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onboarding_operations
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.advance_onboarding_v2(
  p_user_id uuid,
  p_expected_revision bigint,
  p_next_step text,
  p_scratch jsonb,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  saved public.onboarding%ROWTYPE;
  previous public.onboarding_operations%ROWTYPE;
  next_allowed text;
  merged_scratch jsonb;
  result_payload jsonb;
BEGIN
  IF p_user_id IS NULL
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_operation_id IS NULL
     OR p_next_step IS NULL
     OR p_next_step NOT IN ('interests', 'personality', 'experts', 'done')
     OR p_scratch IS NULL
     OR jsonb_typeof(p_scratch) IS DISTINCT FROM 'object'
     OR octet_length(p_scratch::text) > 16384 THEN
    RAISE EXCEPTION 'Invalid onboarding update' USING ERRCODE = '22023';
  END IF;

  -- Same user + operation ID is serialized before receipt lookup. If the
  -- first request committed but its response was lost, retries return exactly
  -- that committed result rather than re-running the transition.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'onboarding-operation:' || p_user_id::text || ':' || p_operation_id::text, 0
  ));

  SELECT * INTO previous
  FROM public.onboarding_operations
  WHERE user_id = p_user_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF previous.expected_revision IS DISTINCT FROM p_expected_revision
       OR previous.next_step IS DISTINCT FROM p_next_step
       OR previous.scratch IS DISTINCT FROM p_scratch THEN
      RAISE EXCEPTION 'Onboarding operation ID reused with different intent'
        USING ERRCODE = '23505';
    END IF;
    RETURN previous.result_payload || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO saved
  FROM public.onboarding
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Onboarding has not started' USING ERRCODE = 'P0002';
  END IF;

  IF saved.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Onboarding revision conflict' USING ERRCODE = '40001';
  END IF;

  next_allowed := CASE saved.current_step
    WHEN 'profile' THEN 'interests'
    WHEN 'interests' THEN 'personality'
    WHEN 'personality' THEN 'experts'
    WHEN 'experts' THEN 'done'
    ELSE NULL
  END;

  IF next_allowed IS NULL OR next_allowed <> p_next_step THEN
    RAISE EXCEPTION 'Invalid onboarding step transition' USING ERRCODE = '22023';
  END IF;

  IF saved.current_step = 'profile' THEN
    IF (p_scratch - 'displayName' - 'bio') IS DISTINCT FROM '{}'::jsonb
       OR jsonb_typeof(p_scratch->'displayName') IS DISTINCT FROM 'string'
       OR length(btrim(p_scratch->>'displayName')) NOT BETWEEN 2 AND 100 THEN
      RAISE EXCEPTION 'Invalid profile onboarding data' USING ERRCODE = '22023';
    END IF;

    IF p_scratch ? 'bio' THEN
      IF jsonb_typeof(p_scratch->'bio') IS DISTINCT FROM 'string'
         OR length(p_scratch->>'bio') > 2000 THEN
        RAISE EXCEPTION 'Invalid profile bio' USING ERRCODE = '22023';
      END IF;
    END IF;

  ELSIF saved.current_step = 'interests' THEN
    IF (p_scratch - 'interests') IS DISTINCT FROM '{}'::jsonb
       OR jsonb_typeof(p_scratch->'interests') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Invalid interests onboarding data' USING ERRCODE = '22023';
    END IF;

    IF jsonb_array_length(p_scratch->'interests') > 30 THEN
      RAISE EXCEPTION 'Too many interests' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_scratch->'interests') AS item
      WHERE jsonb_typeof(item) IS DISTINCT FROM 'string'
         OR length(btrim(item #>> '{}')) NOT BETWEEN 1 AND 40
    ) THEN
      RAISE EXCEPTION 'Invalid interest value' USING ERRCODE = '22023';
    END IF;

    IF (
      SELECT count(DISTINCT lower(btrim(item #>> '{}')))
      FROM jsonb_array_elements(p_scratch->'interests') AS item
    ) <> jsonb_array_length(p_scratch->'interests') THEN
      RAISE EXCEPTION 'Duplicate interests are not allowed' USING ERRCODE = '22023';
    END IF;

  ELSE
    IF p_scratch IS DISTINCT FROM '{}'::jsonb THEN
      RAISE EXCEPTION 'This step does not accept scratch data' USING ERRCODE = '22023';
    END IF;
  END IF;

  merged_scratch := coalesce(saved.scratch, '{}'::jsonb) || p_scratch;

  -- Profile fields and onboarding checkpoint are committed atomically.
  IF saved.current_step = 'profile' THEN
    UPDATE public.profiles
    SET display_name = btrim(p_scratch->>'displayName'),
        bio = coalesce(p_scratch->>'bio', ''),
        updated_at = now()
    WHERE id = p_user_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Profile row unavailable' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  UPDATE public.onboarding
  SET current_step = p_next_step,
      scratch = merged_scratch,
      profile_completed_at = CASE WHEN saved.current_step = 'profile' THEN now() ELSE saved.profile_completed_at END,
      interests_completed_at = CASE WHEN saved.current_step = 'interests' THEN now() ELSE saved.interests_completed_at END,
      personality_completed_at = CASE WHEN saved.current_step = 'personality' THEN now() ELSE saved.personality_completed_at END,
      experts_completed_at = CASE WHEN saved.current_step = 'experts' THEN now() ELSE saved.experts_completed_at END,
      completed_at = CASE WHEN p_next_step = 'done' THEN now() ELSE saved.completed_at END,
      revision = saved.revision + 1,
      updated_at = now()
  WHERE user_id = p_user_id
  RETURNING * INTO saved;

  result_payload := to_jsonb(saved) || jsonb_build_object('replayed', false);

  INSERT INTO public.onboarding_operations(
    user_id, operation_id, expected_revision, next_step, scratch, result_payload
  ) VALUES (
    p_user_id, p_operation_id, p_expected_revision, p_next_step, p_scratch, result_payload
  );

  RETURN result_payload;
END;
$func$;

-- The earlier CAS function has no operation receipts. Remove its service-role
-- execution path; the route must use v2 after this migration is installed.
REVOKE ALL ON FUNCTION public.advance_onboarding_v1(uuid,bigint,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid)
  TO service_role;
