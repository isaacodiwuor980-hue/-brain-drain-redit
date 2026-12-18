-- Forward-only hardening for weighted vote SQL.
-- Keep unapplied until the exact live schema, private authorization helper,
-- backup/restore and two-account PostgREST contracts are independently verified.
-- Legacy comment-target receipts are retained; new weighted comment votes are
-- prohibited because comment voting has a separate binary contract.

BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('private.can_view_post_v1(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'private.can_view_post_v1 is required before weighted vote hardening';
  END IF;
  IF to_regclass('public.posts') IS NULL
     OR to_regclass('public.reactions') IS NULL
     OR to_regclass('public.weighted_vote_revisions') IS NULL
     OR to_regclass('public.weighted_vote_operations') IS NULL THEN
    RAISE EXCEPTION 'Required post/reaction/vote objects are missing';
  END IF;
END
$preflight$;

-- Replace the old generic post/comment target checks with post-only checks.
-- NOT VALID preserves historic comment-target receipts while enforcing the
-- contract for all new/updated rows. It can be validated later only after an
-- approved retention/reconciliation plan decides what to do with old receipts.
ALTER TABLE public.weighted_vote_revisions
  DROP CONSTRAINT IF EXISTS weighted_vote_revisions_target_type_check;
ALTER TABLE public.weighted_vote_revisions
  DROP CONSTRAINT IF EXISTS weighted_vote_revisions_post_only_check;
ALTER TABLE public.weighted_vote_revisions
  ADD CONSTRAINT weighted_vote_revisions_post_only_check
  CHECK (target_type = 'post') NOT VALID;

ALTER TABLE public.weighted_vote_operations
  DROP CONSTRAINT IF EXISTS weighted_vote_operations_target_type_check;
ALTER TABLE public.weighted_vote_operations
  DROP CONSTRAINT IF EXISTS weighted_vote_operations_post_only_check;
ALTER TABLE public.weighted_vote_operations
  ADD CONSTRAINT weighted_vote_operations_post_only_check
  CHECK (target_type = 'post') NOT VALID;

-- Preserve the versioned own-state API and idempotent write semantics, but
-- require the current authenticated viewer to be able to see the post now.
-- This rejects private, hidden/deleted, blocked and non-member Circle targets
-- at the database boundary even if a stale API handler reaches the RPC.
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
     OR p_target_type <> 'post'
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid vote target' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_post_id
    FROM public.posts
    WHERE id = p_target_id;

  IF v_post_id IS NULL OR NOT private.can_view_post_v1(v_post_id, p_user_id) THEN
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
     OR p_target_type <> 'post'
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

  -- Lock the post against deletion/audience mutation, then enforce the
  -- same fail-closed audience/block/membership/moderation predicate as feed
  -- snapshot reads. This check runs inside the same SECURITY DEFINER transaction
  -- that writes the caller's vote.
  SELECT id INTO v_post_id
    FROM public.posts
    WHERE id = p_target_id
    FOR SHARE;

  IF v_post_id IS NULL OR NOT private.can_view_post_v1(v_post_id, p_user_id) THEN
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

COMMIT;
