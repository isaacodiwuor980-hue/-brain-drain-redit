-- PROPOSAL ONLY — NOT A DEPLOYABLE MIGRATION.
-- Binary comment voting and immutable position snapshots.
--
-- Prerequisites for a later reviewed migration:
--   * Reconcile the primary and staging migration histories and live function bodies.
--   * Verify that comments are written only through create_post_comment_idempotent.
--   * Verify the post weighted-vote RPC is the only writer of post reactions and
--     that it locks weighted_vote_revisions after locking the parent post.
--   * Take and restore-test an isolated staging backup.
--
-- Product contract:
--   * Original posts retain weighted reactions and tiers.
--   * Comments/replies have only upvote/downvote/remove. There is no comment tier
--     or comment vote weight.
--   * Author position is captured once when the comment is created.
--   * Voter position is captured when an active comment vote is created or changed.
--   * Position comes from exactly one parent-post reaction_type: upvote=agree,
--     downvote=disagree. No row or multiple conflicting rows means unknown (NULL).
--   * Tier and reaction_tier_source are deliberately not stored on comment votes.
--     A future tier diagnostic must use separate access-controlled storage.
--
-- Existing comments receive NULL/unknown snapshots. Their historic position must
-- not be reconstructed from today's reaction state.

BEGIN;

-- Internal SECURITY DEFINER helpers live outside the exposed public schema.
-- Public RPCs are service_role-only and also validate the request JWT role.
CREATE SCHEMA IF NOT EXISTS tsrg_private;
REVOKE ALL ON SCHEMA tsrg_private FROM PUBLIC, anon, authenticated, service_role;

-- Database-side hard interlock. This source-owned constant remains false until
-- the real visibility/block/audience/moderation authorization primitive and
-- connected Supabase tests are approved. Tests may override it only in their
-- disposable database after separately asserting the default-off behavior.
CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT false;
$function$;

REVOKE ALL ON FUNCTION tsrg_private.binary_comment_vote_release_approved()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION tsrg_private.assert_service_role_request()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') IS DISTINCT FROM 'service_role'
     OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Privileged comment-vote request required'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION tsrg_private.assert_service_role_request()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.binary_comment_vote_release_approved()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.comment_author_position_snapshots (
  comment_id text PRIMARY KEY
    REFERENCES public.comments(id) ON DELETE CASCADE,
  author_position text
    CHECK (author_position IS NULL OR author_position IN ('agree', 'disagree')),
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.comment_vote_revisions (
  comment_id text NOT NULL
    REFERENCES public.comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (user_id, comment_id)
);

-- One current binary vote per user/comment. This table has no tier, confidence,
-- stake, weight, total, author snapshot or public voter identity.
CREATE TABLE public.comment_votes (
  comment_id text NOT NULL
    REFERENCES public.comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('upvote', 'downvote')),
  voter_parent_post_position text
    CHECK (
      voter_parent_post_position IS NULL
      OR voter_parent_post_position IN ('agree', 'disagree')
    ),
  revision bigint NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);

-- Operation receipts serialize retries and preserve the exact result/snapshot
-- of each completed request. They are private stance-related data and cascade
-- on account or comment deletion.
CREATE TABLE public.comment_vote_operations (
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  comment_id text NOT NULL
    REFERENCES public.comments(id) ON DELETE CASCADE,
  desired_direction text
    CHECK (desired_direction IS NULL OR desired_direction IN ('upvote', 'downvote')),
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  result_revision bigint NOT NULL CHECK (result_revision >= 0),
  result_direction text
    CHECK (result_direction IS NULL OR result_direction IN ('upvote', 'downvote')),
  result_voter_parent_post_position text
    CHECK (
      result_voter_parent_post_position IS NULL
      OR result_voter_parent_post_position IN ('agree', 'disagree')
    ),
  state_changed boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
);

CREATE INDEX comment_votes_comment_idx
  ON public.comment_votes(comment_id);

ALTER TABLE public.comment_author_position_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_vote_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_vote_operations ENABLE ROW LEVEL SECURITY;

-- No browser role or service-role client may query/mutate snapshot or vote
-- tables directly. SECURITY DEFINER functions below are the only interface.
REVOKE ALL ON TABLE public.comment_author_position_snapshots
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.comment_vote_revisions
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.comment_votes
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.comment_vote_operations
  FROM PUBLIC, anon, authenticated, service_role;

-- Shared capture helper. It serializes with the existing post-vote writer by
-- locking the same weighted_vote_revisions row in the same post->revision order.
-- Position is independent of tier provenance: direction is the explicit
-- agree/disagree choice; tiers are deliberately ignored here.
CREATE OR REPLACE FUNCTION tsrg_private.capture_parent_post_position(
  p_user_id uuid,
  p_post_id text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint;
  v_count integer := 0;
  v_direction text;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();

  IF p_user_id IS NULL OR p_post_id IS NULL OR p_post_id = '' THEN
    RAISE EXCEPTION 'Invalid position snapshot target' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Position snapshot post unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.weighted_vote_revisions(user_id, target_type, target_id)
    VALUES (p_user_id, 'post', p_post_id)
    ON CONFLICT (user_id, target_type, target_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = 'post'
      AND target_id = p_post_id
    FOR UPDATE;

  SELECT count(*)::integer, min(reaction_type)
    INTO v_count, v_direction
    FROM public.reactions
    WHERE target_type = 'post'
      AND target_id = p_post_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_count = 1 AND v_direction = 'upvote' THEN
    RETURN 'agree';
  ELSIF v_count = 1 AND v_direction = 'downvote' THEN
    RETURN 'disagree';
  END IF;

  -- No vote or ambiguous legacy state: preserve unknown, never infer a side.
  RETURN NULL;
END;
$function$;

-- The existing idempotent comment RPC inserts the comment once. This AFTER
-- INSERT trigger captures only on first creation; replaying the same stable ID
-- does not recompute or rewrite the snapshot.
CREATE OR REPLACE FUNCTION tsrg_private.capture_comment_author_position_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_position text;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();
  IF NOT tsrg_private.binary_comment_vote_release_approved() THEN
    -- Shared comment creation can continue without collecting position data.
    RETURN NEW;
  END IF;
  v_position := tsrg_private.capture_parent_post_position(NEW.user_id, NEW.post_id);

  INSERT INTO public.comment_author_position_snapshots(
    comment_id, author_position
  ) VALUES (
    NEW.id, v_position
  );

  RETURN NEW;
END;
$function$;

CREATE TRIGGER comments_capture_author_position
  AFTER INSERT ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION tsrg_private.capture_comment_author_position_snapshot();

-- Snapshots are append-only. Account/comment deletion can still cascade.
CREATE OR REPLACE FUNCTION tsrg_private.reject_comment_author_snapshot_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'Comment author position snapshots are immutable'
    USING ERRCODE = '23514';
END;
$function$;

CREATE TRIGGER comment_author_position_immutable
  BEFORE UPDATE ON public.comment_author_position_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION tsrg_private.reject_comment_author_snapshot_update();

CREATE OR REPLACE FUNCTION tsrg_private.reject_comment_vote_operation_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'Comment vote operation receipts are immutable'
    USING ERRCODE = '23514';
END;
$function$;

CREATE TRIGGER comment_vote_operation_immutable
  BEFORE UPDATE ON public.comment_vote_operations
  FOR EACH ROW
  EXECUTE FUNCTION tsrg_private.reject_comment_vote_operation_update();

-- Read only the authenticated account's own binary comment-vote state.
-- Neither snapshots nor aggregate counts are returned.
CREATE OR REPLACE FUNCTION public.get_own_binary_comment_vote(
  p_user_id uuid,
  p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint := 0;
  v_direction text;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();
  IF NOT tsrg_private.binary_comment_vote_release_approved() THEN
    RAISE EXCEPTION 'Binary comment voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL
     OR p_comment_id IS NULL
     OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid comment vote target' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT revision INTO v_revision
    FROM public.comment_vote_revisions
    WHERE user_id = p_user_id AND comment_id = p_comment_id;
  v_revision := coalesce(v_revision, 0);

  SELECT direction INTO v_direction
    FROM public.comment_votes
    WHERE user_id = p_user_id AND comment_id = p_comment_id;

  RETURN jsonb_build_object(
    'commentId', p_comment_id,
    'revision', v_revision,
    'direction', v_direction
  );
END;
$function$;

-- Desired-state mutation:
--   'upvote'/'downvote' => create or switch the one active binary vote.
--   NULL                => remove the active vote.
-- Successful retries with the same operation ID and payload replay the stored
-- result. A reused operation ID with another payload is a conflict. A stale
-- revision is a CAS conflict. Identical desired state is a recorded no-op.
CREATE OR REPLACE FUNCTION public.set_binary_comment_vote(
  p_user_id uuid,
  p_comment_id text,
  p_desired_direction text,
  p_expected_revision bigint,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_post_id text;
  v_comment_author_id uuid;
  v_revision bigint;
  v_result_revision bigint;
  v_current_direction text;
  v_current_position text;
  v_result_direction text;
  v_result_position text;
  v_previous public.comment_vote_operations%ROWTYPE;
  v_state_changed boolean := false;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();
  IF NOT tsrg_private.binary_comment_vote_release_approved() THEN
    RAISE EXCEPTION 'Binary comment voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL
     OR p_comment_id IS NULL
     OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_operation_id IS NULL
     OR NOT (
       p_desired_direction IS NULL
       OR p_desired_direction IN ('upvote', 'downvote')
     ) THEN
    RAISE EXCEPTION 'Invalid binary comment vote request' USING ERRCODE = '22023';
  END IF;

  -- Match the established comment lifecycle lock order: post, then comment.
  -- The initial lookup is not a lock; the locked re-read validates the row.
  SELECT post_id INTO v_post_id
    FROM public.comments
    WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment parent post unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT user_id INTO v_comment_author_id
    FROM public.comments
    WHERE id = p_comment_id
      AND post_id = v_post_id
      AND deleted_at IS NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF v_comment_author_id = p_user_id THEN
    RAISE EXCEPTION 'Self-voting on a comment is not allowed' USING ERRCODE = '42501';
  END IF;

  -- RELEASE BLOCKER: the centralized transactional visibility/audience/Circle,
  -- two-way block, moderation and account-eligibility authorization primitive
  -- must run here before replay lookup. It is not represented in the verified
  -- schema yet, so the source and SQL release interlocks must remain false.
  -- Resolve and lock the current target before replay so deleted/tombstoned
  -- comments cannot reveal a prior operation receipt.
  -- Same user + operation ID serializes retries even when a buggy client
  -- submits that ID concurrently for different comments.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'binary-comment-vote-operation:' || p_user_id::text || ':' || p_operation_id::text, 0
  ));

  SELECT * INTO v_previous
    FROM public.comment_vote_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF v_previous.comment_id IS DISTINCT FROM p_comment_id
       OR v_previous.desired_direction IS DISTINCT FROM p_desired_direction
       OR v_previous.expected_revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Comment vote operation ID reused with different intent'
        USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'commentId', p_comment_id,
      'revision', v_previous.result_revision,
      'direction', v_previous.result_direction,
      'replayed', true
    );
  END IF;

  INSERT INTO public.comment_vote_revisions(user_id, comment_id)
    VALUES (p_user_id, p_comment_id)
    ON CONFLICT (user_id, comment_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.comment_vote_revisions
    WHERE user_id = p_user_id AND comment_id = p_comment_id
    FOR UPDATE;

  IF v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Comment vote revision conflict' USING ERRCODE = '40001';
  END IF;

  SELECT direction, voter_parent_post_position
    INTO v_current_direction, v_current_position
    FROM public.comment_votes
    WHERE user_id = p_user_id AND comment_id = p_comment_id
    FOR UPDATE;

  -- Product rule: an existing direction cannot be changed in one operation.
  -- Remove first, then submit a separate operation selecting the other side.
  IF v_current_direction IS NOT NULL
     AND p_desired_direction IS NOT NULL
     AND v_current_direction IS DISTINCT FROM p_desired_direction THEN
    RAISE EXCEPTION 'Remove your current comment vote before changing direction'
      USING ERRCODE = 'P1001';
  END IF;

  IF v_current_direction IS NOT DISTINCT FROM p_desired_direction THEN
    -- Same desired state is a no-op. In particular, a later edit to the
    -- user's parent-post position does not rewrite an existing vote snapshot.
    v_result_revision := v_revision;
    v_result_direction := v_current_direction;
    v_result_position := v_current_position;
  ELSIF p_desired_direction IS NULL THEN
    DELETE FROM public.comment_votes
      WHERE user_id = p_user_id AND comment_id = p_comment_id;

    UPDATE public.comment_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id AND comment_id = p_comment_id
      RETURNING revision INTO v_result_revision;

    v_result_direction := NULL;
    v_result_position := NULL;
    v_state_changed := true;
  ELSE
    -- The helper locks the same per-user/post revision row as the weighted
    -- post-vote RPC, so the snapshot is consistent with the vote state at this
    -- transaction's serialization point.
    v_result_position := tsrg_private.capture_parent_post_position(p_user_id, v_post_id);

    UPDATE public.comment_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id AND comment_id = p_comment_id
      RETURNING revision INTO v_result_revision;

    INSERT INTO public.comment_votes(
      comment_id, user_id, direction, voter_parent_post_position,
      revision, created_at, updated_at
    ) VALUES (
      p_comment_id, p_user_id, p_desired_direction, v_result_position,
      v_result_revision, now(), now()
    )
    ON CONFLICT (comment_id, user_id) DO UPDATE SET
      direction = EXCLUDED.direction,
      voter_parent_post_position = EXCLUDED.voter_parent_post_position,
      revision = EXCLUDED.revision,
      updated_at = EXCLUDED.updated_at;

    v_result_direction := p_desired_direction;
    v_state_changed := true;
  END IF;

  INSERT INTO public.comment_vote_operations(
    user_id, operation_id, comment_id, desired_direction,
    expected_revision, result_revision, result_direction,
    result_voter_parent_post_position, state_changed
  ) VALUES (
    p_user_id, p_operation_id, p_comment_id, p_desired_direction,
    p_expected_revision, v_result_revision, v_result_direction,
    v_result_position, v_state_changed
  );

  RETURN jsonb_build_object(
    'commentId', p_comment_id,
    'revision', v_result_revision,
    'direction', v_result_direction,
    'replayed', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION tsrg_private.assert_service_role_request()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.capture_parent_post_position(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.capture_comment_author_position_snapshot()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.reject_comment_author_snapshot_update()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.reject_comment_vote_operation_update()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_own_binary_comment_vote(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_binary_comment_vote(uuid, text, text, bigint, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.get_own_binary_comment_vote(uuid, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_binary_comment_vote(uuid, text, text, bigint, uuid)
  TO service_role;

COMMIT;
