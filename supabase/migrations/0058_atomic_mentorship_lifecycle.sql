-- Atomic, versioned mentorship lifecycle.
-- Source migration only. The API mutation gate and database flag default OFF.
-- Do not enable until this migration is applied and independently verified in
-- an approved non-production Supabase project with two synthetic accounts.
--
-- Every state change is serialized by row lock, checked against the expected
-- revision, authorized against the stored participant UUIDs, and recorded
-- against a caller-scoped operation ID for safe retry after a lost response.

ALTER TABLE public.mentors
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mentors_revision_nonnegative_check'
      AND conrelid = 'public.mentors'::regclass
  ) THEN
    ALTER TABLE public.mentors
      ADD CONSTRAINT mentors_revision_nonnegative_check CHECK (revision >= 0);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.mentors
    WHERE status IN ('requested', 'accepted', 'active')
    GROUP BY mentee_user_id, expert_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate open mentorships exist; reconcile them before applying 0058';
  END IF;
END
$migration$;

-- Enforce one open mentorship per mentee/expert pair, including concurrent
-- requests from different devices. Terminal records remain in the history.
CREATE UNIQUE INDEX IF NOT EXISTS mentors_one_open_pair_idx
  ON public.mentors(mentee_user_id, expert_id)
  WHERE status IN ('requested', 'accepted', 'active');

CREATE TABLE IF NOT EXISTS public.mentorship_operations (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('request', 'accept', 'start', 'decline', 'complete', 'cancel')),
  -- Account deletion must not be blocked by another participant's receipt.
  -- The mentorship and its receipts are erased together when a participant is deleted.
  mentorship_id uuid NOT NULL REFERENCES public.mentors(id) ON DELETE CASCADE,
  request_payload jsonb NOT NULL CHECK (jsonb_typeof(request_payload) = 'object'),
  result_payload jsonb NOT NULL CHECK (jsonb_typeof(result_payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, operation_id)
);

ALTER TABLE public.mentors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mentorship_operations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mentorship_operations
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.mentors
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.mentors TO service_role;

CREATE OR REPLACE FUNCTION public.create_mentorship_request_v1(
  p_mentee_user_id uuid,
  p_expert_id uuid,
  p_topic_id text,
  p_goal text,
  p_ends_at timestamptz,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_expert public.experts%ROWTYPE;
  v_mentorship public.mentors%ROWTYPE;
  v_previous public.mentorship_operations%ROWTYPE;
  v_payload jsonb;
  v_result jsonb;
BEGIN
  IF p_mentee_user_id IS NULL OR p_expert_id IS NULL OR p_operation_id IS NULL
     OR (p_topic_id IS NOT NULL AND (length(p_topic_id) < 1 OR length(p_topic_id) > 80))
     OR (p_goal IS NOT NULL AND char_length(btrim(p_goal)) > 2000)
     OR (p_ends_at IS NOT NULL AND p_ends_at <= clock_timestamp()) THEN
    RAISE EXCEPTION 'Invalid mentorship request' USING ERRCODE = '22023';
  END IF;

  v_payload := jsonb_build_object(
    'expertId', p_expert_id,
    'topicId', p_topic_id,
    'goal', nullif(btrim(coalesce(p_goal, '')), ''),
    'endsAt', p_ends_at
  );

  -- Serialize duplicate operation IDs and duplicate active pair attempts.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_mentee_user_id::text || ':' || p_operation_id::text, 1
  ));
  SELECT * INTO v_previous
    FROM public.mentorship_operations
    WHERE actor_id = p_mentee_user_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_previous.action IS DISTINCT FROM 'request'
       OR v_previous.request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'Operation ID reused with different intent' USING ERRCODE = '23505';
    END IF;
    RETURN v_previous.result_payload || jsonb_build_object('replayed', true);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_mentee_user_id::text || ':' || p_expert_id::text, 2
  ));

  SELECT * INTO v_expert
    FROM public.experts
    WHERE id = p_expert_id
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expert unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF v_expert.credential_status IS DISTINCT FROM 'verified'
     OR v_expert.is_public IS DISTINCT FROM true
     OR v_expert.user_id IS NULL THEN
    RAISE EXCEPTION 'Expert is not eligible for mentorship' USING ERRCODE = '23514';
  END IF;
  IF v_expert.user_id = p_mentee_user_id THEN
    RAISE EXCEPTION 'Cannot request yourself as a mentor' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.mentors(
    expert_id, mentor_user_id, mentee_user_id, topic_id,
    status, goal, ends_at, revision
  ) VALUES (
    p_expert_id, v_expert.user_id, p_mentee_user_id, p_topic_id,
    'requested', nullif(btrim(coalesce(p_goal, '')), ''), p_ends_at, 0
  )
  RETURNING * INTO v_mentorship;

  v_result := to_jsonb(v_mentorship) || jsonb_build_object('replayed', false);
  INSERT INTO public.mentorship_operations(
    actor_id, operation_id, action, mentorship_id, request_payload, result_payload
  ) VALUES (
    p_mentee_user_id, p_operation_id, 'request', v_mentorship.id, v_payload, v_result
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.transition_mentorship_v1(
  p_actor_id uuid,
  p_mentorship_id uuid,
  p_action text,
  p_expected_revision bigint,
  p_operation_id uuid,
  p_completion_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_mentorship public.mentors%ROWTYPE;
  v_previous public.mentorship_operations%ROWTYPE;
  v_payload jsonb;
  v_next_status text;
  v_now timestamptz := clock_timestamp();
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_mentorship_id IS NULL OR p_operation_id IS NULL
     OR p_expected_revision IS NULL OR p_expected_revision < 0
     OR p_action IS NULL OR p_action NOT IN ('accept', 'start', 'decline', 'complete', 'cancel')
     OR (p_completion_notes IS NOT NULL AND char_length(p_completion_notes) > 2000)
     OR (p_action <> 'complete' AND p_completion_notes IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid mentorship transition' USING ERRCODE = '22023';
  END IF;

  v_payload := jsonb_build_object(
    'mentorshipId', p_mentorship_id,
    'action', p_action,
    'expectedRevision', p_expected_revision,
    'completionNotes', nullif(btrim(coalesce(p_completion_notes, '')), '')
  );

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_actor_id::text || ':' || p_operation_id::text, 1
  ));
  SELECT * INTO v_previous
    FROM public.mentorship_operations
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_previous.action IS DISTINCT FROM p_action
       OR v_previous.mentorship_id IS DISTINCT FROM p_mentorship_id
       OR v_previous.request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'Operation ID reused with different intent' USING ERRCODE = '23505';
    END IF;
    RETURN v_previous.result_payload || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO v_mentorship
    FROM public.mentors
    WHERE id = p_mentorship_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mentorship unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF v_mentorship.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Mentorship revision conflict' USING ERRCODE = '40001';
  END IF;

  IF p_action IN ('accept', 'start', 'decline')
     AND v_mentorship.mentor_user_id <> p_actor_id THEN
    RAISE EXCEPTION 'Mentor participation required' USING ERRCODE = '42501';
  END IF;

  -- Verification/publication can be revoked between request and acceptance.
  -- Re-check the current expert record before allowing a new acceptance/start.
  IF p_action IN ('accept', 'start') AND NOT EXISTS (
    SELECT 1 FROM public.experts e
    WHERE e.id = v_mentorship.expert_id
      AND e.user_id = v_mentorship.mentor_user_id
      AND e.credential_status = 'verified'
      AND e.is_public = true
  ) THEN
    RAISE EXCEPTION 'Expert is no longer eligible for mentorship' USING ERRCODE = '23514';
  END IF;
  IF p_action IN ('complete', 'cancel')
     AND p_actor_id NOT IN (v_mentorship.mentor_user_id, v_mentorship.mentee_user_id) THEN
    RAISE EXCEPTION 'Mentorship participation required' USING ERRCODE = '42501';
  END IF;

  v_next_status := CASE
    WHEN p_action = 'accept' AND v_mentorship.status = 'requested' THEN 'accepted'
    WHEN p_action = 'start' AND v_mentorship.status = 'accepted' THEN 'active'
    WHEN p_action = 'decline' AND v_mentorship.status = 'requested' THEN 'declined'
    WHEN p_action = 'complete' AND v_mentorship.status = 'active' THEN 'completed'
    WHEN p_action = 'cancel' AND v_mentorship.status IN ('requested', 'accepted', 'active') THEN 'cancelled'
    ELSE NULL
  END;
  IF v_next_status IS NULL THEN
    RAISE EXCEPTION 'Invalid mentorship state transition' USING ERRCODE = '23514';
  END IF;

  UPDATE public.mentors
     SET status = v_next_status,
         started_at = CASE WHEN p_action = 'start' THEN coalesce(started_at, v_now) ELSE started_at END,
         completed_at = CASE WHEN p_action = 'complete' THEN v_now ELSE completed_at END,
         completion_notes = CASE WHEN p_action = 'complete' THEN nullif(btrim(coalesce(p_completion_notes, '')), '') ELSE completion_notes END,
         revision = revision + 1,
         updated_at = v_now
   WHERE id = p_mentorship_id
   RETURNING * INTO v_mentorship;

  v_result := to_jsonb(v_mentorship) || jsonb_build_object('replayed', false);
  INSERT INTO public.mentorship_operations(
    actor_id, operation_id, action, mentorship_id, request_payload, result_payload
  ) VALUES (
    p_actor_id, p_operation_id, p_action, p_mentorship_id, v_payload, v_result
  );

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_mentorship_request_v1(uuid,uuid,text,text,timestamptz,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.transition_mentorship_v1(uuid,uuid,text,bigint,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_mentorship_request_v1(uuid,uuid,text,text,timestamptz,uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.transition_mentorship_v1(uuid,uuid,text,bigint,uuid,text)
  TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('mentorship_v1', false)
ON CONFLICT (name) DO NOTHING;
