-- Versioned, atomic onboarding state. Prevents stale tabs from replacing
-- newer scratch data or skipping state-machine steps.
ALTER TABLE public.onboarding
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0;

ALTER TABLE public.onboarding
  ADD CONSTRAINT onboarding_revision_nonnegative_check CHECK (revision >= 0);

CREATE OR REPLACE FUNCTION public.start_onboarding_v1(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  saved public.onboarding%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid onboarding identity' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.onboarding(user_id, current_step, scratch, revision)
  VALUES (p_user_id, 'profile', '{}'::jsonb, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO saved FROM public.onboarding
  WHERE user_id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Onboarding state unavailable' USING ERRCODE = 'P0002';
  END IF;
  RETURN to_jsonb(saved);
END;
$func$;

CREATE OR REPLACE FUNCTION public.advance_onboarding_v1(
  p_user_id uuid,
  p_expected_revision bigint,
  p_next_step text,
  p_scratch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  saved public.onboarding%ROWTYPE;
  next_allowed text;
  merged_scratch jsonb;
  interest text;
BEGIN
  IF p_user_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 0
     OR p_next_step IS NULL OR p_next_step NOT IN ('interests', 'personality', 'experts', 'done')
     OR p_scratch IS NULL OR jsonb_typeof(p_scratch) <> 'object'
     OR octet_length(p_scratch::text) > 16384 THEN
    RAISE EXCEPTION 'Invalid onboarding update' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO saved FROM public.onboarding
  WHERE user_id = p_user_id FOR UPDATE;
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
    IF (p_scratch - 'displayName' - 'bio') <> '{}'::jsonb
       OR jsonb_typeof(p_scratch->'displayName') <> 'string'
       OR length(btrim(p_scratch->>'displayName')) NOT BETWEEN 2 AND 100
       OR (p_scratch ? 'bio' AND (
         jsonb_typeof(p_scratch->'bio') <> 'string'
         OR length(p_scratch->>'bio') > 2000
       )) THEN
      RAISE EXCEPTION 'Invalid profile onboarding data' USING ERRCODE = '22023';
    END IF;
  ELSIF saved.current_step = 'interests' THEN
    IF (p_scratch - 'interests') <> '{}'::jsonb
       OR jsonb_typeof(p_scratch->'interests') <> 'array'
       OR jsonb_array_length(p_scratch->'interests') > 30 THEN
      RAISE EXCEPTION 'Invalid interests onboarding data' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_scratch->'interests') AS item
      WHERE jsonb_typeof(item) <> 'string'
         OR length(btrim(item #>> '{}')) NOT BETWEEN 1 AND 40
    ) THEN
      RAISE EXCEPTION 'Invalid interest value' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(DISTINCT lower(btrim(item #>> '{}')))
        FROM jsonb_array_elements(p_scratch->'interests') AS item)
       <> jsonb_array_length(p_scratch->'interests') THEN
      RAISE EXCEPTION 'Duplicate interests are not allowed' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF p_scratch <> '{}'::jsonb THEN
      RAISE EXCEPTION 'This step does not accept scratch data' USING ERRCODE = '22023';
    END IF;
  END IF;

  merged_scratch := coalesce(saved.scratch, '{}'::jsonb) || p_scratch;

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

  RETURN to_jsonb(saved);
END;
$func$;

REVOKE ALL ON FUNCTION public.start_onboarding_v1(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.advance_onboarding_v1(uuid,bigint,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_onboarding_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.advance_onboarding_v1(uuid,bigint,text,jsonb) TO service_role;
