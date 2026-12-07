-- Versioned private weighted reactions with mandatory remove-then-select.
-- Source-only migration: voting routes and UI remain hard-disabled until
-- identity provisioning, all writers, recovery and live authorization are
-- independently verified.
--
-- This protocol uses the canonical Supabase Auth UUID. The API derives
-- p_user_id from the verified Supabase access token; no legacy identity map is used.
-- Clients never receive counts, scores, other voter IDs or operation receipts.

CREATE TABLE IF NOT EXISTS public.weighted_vote_revisions (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 120),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (user_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS public.weighted_vote_operations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 120),
  desired_direction text CHECK (desired_direction IN ('upvote', 'downvote')),
  desired_tier text CHECK (desired_tier IN ('mouth', 'lunch', 'house', 'life')),
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  result_revision bigint NOT NULL CHECK (result_revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id),
  CHECK (
    (desired_direction IS NULL AND desired_tier IS NULL)
    OR (desired_direction IS NOT NULL AND desired_tier IS NOT NULL)
  )
);

ALTER TABLE public.weighted_vote_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weighted_vote_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.weighted_vote_revisions
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.weighted_vote_operations
  FROM PUBLIC, anon, authenticated, service_role;

-- Reaction rows are readable by the server for own-state projection and
-- repost rendering, but no role may mutate them outside the RPCs below.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.reactions FROM PUBLIC, anon, authenticated, service_role;
REVOKE SELECT ON TABLE public.reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reactions TO service_role;

-- Older deployments may contain a one-step writer that is not part of
-- this repository's clean migration chain. Revoke it when present; never make
-- a fresh install fail because an optional legacy function is absent.
DO $legacy_writer$
BEGIN
  IF to_regprocedure('public.toggle_weighted_reaction(uuid,text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$legacy_writer$;

DO $migration$
BEGIN
  -- The old preview function accepts an arbitrary user UUID and returns that
  -- person's vote state. Revoke it so the versioned API cannot be bypassed or
  -- used as a cross-account vote-state oracle by a stale server handler.
  IF to_regprocedure('public.preview_reaction_state(uuid,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.preview_reaction_state(uuid,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;

  -- The pre-v2 authority-weighted vote store is no longer a supported writer.
  -- Disable direct service-role access as well as its historical SECURITY
  -- DEFINER setter; retain the table and its rows for audit/reconciliation.
  IF to_regclass('public.tiered_post_votes') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public.tiered_post_votes FROM PUBLIC, anon, authenticated, service_role';
  END IF;

  IF to_regprocedure('public.toggle_post_reaction_atomic(text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.toggle_post_reaction_atomic(text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_post_reaction_atomic(text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_post_reaction_atomic(text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_tiered_post_vote(text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_tiered_post_vote(text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_tiered_post_vote_v2(text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_tiered_post_vote_v2(text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.experimental_set_vote_cas(text,text,text,bigint,uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.experimental_set_vote_cas(text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.experimental_set_vote_two_step(text,text,text,bigint,uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.experimental_set_vote_two_step(text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.get_weighted_reaction_state(
  p_user_id uuid,
  p_target_type text,
  p_target_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint := 0;
  v_count integer := 0;
  v_direction text;
  v_tier text;
  v_source text;
  v_post_id text;
BEGIN
  IF p_user_id IS NULL
     OR p_target_type IS NULL
     OR p_target_type NOT IN ('post', 'comment')
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid vote target' USING ERRCODE = '22023';
  END IF;

  IF p_target_type = 'post' THEN
    SELECT id INTO v_post_id FROM public.posts WHERE id = p_target_id;
  ELSE
    SELECT post_id INTO v_post_id
      FROM public.comments
      WHERE id = p_target_id AND deleted_at IS NULL;
  END IF;

  IF v_post_id IS NULL THEN
    RAISE EXCEPTION 'Vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = p_target_type
      AND target_id = p_target_id;

  v_revision := coalesce(v_revision, 0);

  SELECT count(*)::integer,
         min(reaction_type),
         min(tier),
         min(reaction_tier_source)
    INTO v_count, v_direction, v_tier, v_source
    FROM public.reactions
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_count > 1 OR (
    v_count = 1 AND (
      v_source IS DISTINCT FROM 'explicit_choice'
      OR v_tier IS NULL
      OR v_tier NOT IN ('mouth', 'lunch', 'house', 'life')
    )
  ) THEN
    RETURN jsonb_build_object(
      'targetType', p_target_type,
      'targetId', p_target_id,
      'revision', v_revision,
      'status', 'needs_review',
      'reaction', null
    );
  END IF;

  RETURN jsonb_build_object(
    'targetType', p_target_type,
    'targetId', p_target_id,
    'revision', v_revision,
    'status', 'ready',
    'reaction', CASE
      WHEN v_count = 1 THEN jsonb_build_object('direction', v_direction, 'tier', v_tier)
      ELSE null
    END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_weighted_reaction_two_step(
  p_user_id uuid,
  p_target_type text,
  p_target_id text,
  p_desired_direction text,
  p_desired_tier text,
  p_expected_revision bigint,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint;
  v_existing_count integer := 0;
  v_existing_direction text;
  v_existing_tier text;
  v_existing_source text;
  v_post_id text;
  v_previous public.weighted_vote_operations%ROWTYPE;
  v_result_revision bigint;
BEGIN
  IF p_user_id IS NULL
     OR p_target_type IS NULL
     OR p_target_type NOT IN ('post', 'comment')
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid vote request' USING ERRCODE = '22023';
  END IF;

  IF p_desired_direction IS NULL THEN
    IF p_desired_tier IS NOT NULL THEN
      RAISE EXCEPTION 'Tier must be null when removing a vote' USING ERRCODE = '22023';
    END IF;
  ELSIF p_desired_direction IN ('upvote', 'downvote') THEN
    IF p_desired_tier IS NULL
       OR p_desired_tier NOT IN ('mouth', 'lunch', 'house', 'life') THEN
      RAISE EXCEPTION 'Invalid vote tier' USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid vote direction' USING ERRCODE = '22023';
  END IF;

  -- Serialize reuse of one caller-scoped operation ID even if buggy clients
  -- submit it against two different targets at the same time. This makes the
  -- receipt lookup deterministic before the target/revision locks are acquired.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'weighted-vote-operation:' || p_user_id::text || ':' || p_operation_id::text, 0
  ));

  -- Lock the target against concurrent deletion before the per-user revision.
  IF p_target_type = 'post' THEN
    SELECT id INTO v_post_id
      FROM public.posts WHERE id = p_target_id FOR SHARE;
  ELSE
    SELECT post_id INTO v_post_id
      FROM public.comments
      WHERE id = p_target_id AND deleted_at IS NULL
      FOR SHARE;
  END IF;

  IF v_post_id IS NULL THEN
    RAISE EXCEPTION 'Vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.weighted_vote_revisions(user_id, target_type, target_id)
    VALUES (p_user_id, p_target_type, p_target_id)
    ON CONFLICT (user_id, target_type, target_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = p_target_type
      AND target_id = p_target_id
    FOR UPDATE;

  -- A completed operation is safe to replay after a lost response.
  SELECT * INTO v_previous
    FROM public.weighted_vote_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF v_previous.target_type IS DISTINCT FROM p_target_type
       OR v_previous.target_id IS DISTINCT FROM p_target_id
       OR v_previous.desired_direction IS DISTINCT FROM p_desired_direction
       OR v_previous.desired_tier IS DISTINCT FROM p_desired_tier
       OR v_previous.expected_revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Operation ID reused with different intent' USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'targetType', p_target_type,
      'targetId', p_target_id,
      'revision', v_previous.result_revision,
      'direction', v_previous.desired_direction,
      'tier', v_previous.desired_tier,
      'replayed', true
    );
  END IF;

  IF v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Vote version conflict' USING ERRCODE = '40001';
  END IF;

  SELECT count(*)::integer,
         min(reaction_type),
         min(tier),
         min(reaction_tier_source)
    INTO v_existing_count, v_existing_direction, v_existing_tier, v_existing_source
    FROM public.reactions
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_existing_count > 1 OR (
    v_existing_count = 1 AND (
      v_existing_source IS DISTINCT FROM 'explicit_choice'
      OR v_existing_tier IS NULL
      OR v_existing_tier NOT IN ('mouth', 'lunch', 'house', 'life')
    )
  ) THEN
    RAISE EXCEPTION 'Existing vote requires review' USING ERRCODE = '23514';
  END IF;

  -- Direction and confidence tier are both part of a selected position.
  -- Either change requires a separate removal operation before selection.
  IF v_existing_count = 1
     AND p_desired_direction IS NOT NULL
     AND (v_existing_direction IS DISTINCT FROM p_desired_direction OR v_existing_tier IS DISTINCT FROM p_desired_tier) THEN
    RAISE EXCEPTION 'Remove your current position before selecting another' USING ERRCODE = '23514';
  END IF;

  v_result_revision := v_revision;

  IF v_existing_count = 1 AND p_desired_direction IS NULL THEN
    DELETE FROM public.reactions
      WHERE target_type = p_target_type
        AND target_id = p_target_id
        AND user_id = p_user_id
        AND reaction_type IN ('upvote', 'downvote');

    UPDATE public.weighted_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id
        AND target_type = p_target_type
        AND target_id = p_target_id
      RETURNING revision INTO v_result_revision;

  ELSIF v_existing_count = 0 AND p_desired_direction IS NOT NULL THEN
    INSERT INTO public.reactions(
      target_type, target_id, user_id, reaction_type, tier, reaction_tier_source
    ) VALUES (
      p_target_type, p_target_id, p_user_id, p_desired_direction, p_desired_tier, 'explicit_choice'
    );

    UPDATE public.weighted_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id
        AND target_type = p_target_type
        AND target_id = p_target_id
      RETURNING revision INTO v_result_revision;
  END IF;

  -- Empty removal and repeated identical selection are recorded no-ops.
  INSERT INTO public.weighted_vote_operations(
    user_id, operation_id, target_type, target_id,
    desired_direction, desired_tier, expected_revision, result_revision
  ) VALUES (
    p_user_id, p_operation_id, p_target_type, p_target_id,
    p_desired_direction, p_desired_tier, p_expected_revision, v_result_revision
  );

  RETURN jsonb_build_object(
    'targetType', p_target_type,
    'targetId', p_target_id,
    'revision', v_result_revision,
    'direction', p_desired_direction,
    'tier', p_desired_tier,
    'replayed', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_weighted_reaction_state(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_weighted_reaction_two_step(uuid, text, text, text, text, bigint, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_weighted_reaction_state(uuid, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_weighted_reaction_two_step(uuid, text, text, text, text, bigint, uuid)
  TO service_role;
