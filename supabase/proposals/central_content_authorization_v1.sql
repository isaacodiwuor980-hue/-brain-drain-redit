-- PROPOSAL ONLY — NOT A DEPLOYABLE MIGRATION.
--
-- Centralized transactional content authorization boundary for service-role
-- reads and writes across posts, comments, and binary comment votes.
--
-- Prerequisites:
--   * Reconcile primary/staging schemas and apply private-by-default post
--     audience, user_blocks, post_moderation_state, comment lifecycle, and
--     comment_binary_votes_v1 prerequisites first.
--   * Keep all release interlocks and server_feature_flags set to false until
--     connected two-account HTTP acceptance tests pass.

BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('private.can_view_post_v1(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'private.can_view_post_v1(text,uuid) is required before central_content_authorization_v1';
  END IF;
  IF to_regprocedure('tsrg_private.binary_comment_vote_release_approved()') IS NULL
     OR to_regprocedure('tsrg_private.assert_service_role_request()') IS NULL THEN
    RAISE EXCEPTION 'tsrg_private comment vote helpers are required before central_content_authorization_v1';
  END IF;
  IF to_regclass('public.posts') IS NULL
     OR to_regclass('public.comments') IS NULL
     OR to_regclass('public.user_blocks') IS NULL
     OR to_regclass('public.post_moderation_state') IS NULL
     OR to_regclass('public.communities') IS NULL
     OR to_regclass('public.community_members') IS NULL THEN
    RAISE EXCEPTION 'Required content/authorization tables are missing';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION private.can_interact_with_post_v1(
  p_post_id text,
  p_actor_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $can_interact_with_post$
  SELECT p_actor_id IS NOT NULL
     AND private.can_view_post_v1(p_post_id, p_actor_id);
$can_interact_with_post$;

CREATE OR REPLACE FUNCTION private.can_view_comment_v1(
  p_comment_id text,
  p_viewer_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $can_view_comment$
  SELECT EXISTS (
    SELECT 1
    FROM public.comments c
    JOIN auth.users comment_author ON comment_author.id = c.user_id
    JOIN public.posts post ON post.id = c.post_id
    WHERE c.id = p_comment_id
      AND comment_author.deleted_at IS NULL
      AND (comment_author.banned_until IS NULL OR comment_author.banned_until <= now())
      AND comment_author.is_anonymous IS NOT TRUE
      AND private.can_view_post_v1(post.id, p_viewer_id)
      AND (
        p_viewer_id IS NULL
        OR c.user_id = p_viewer_id
        OR NOT EXISTS (
          SELECT 1 FROM public.user_blocks block_edge
          WHERE (block_edge.blocker_id = p_viewer_id AND block_edge.blocked_id = c.user_id)
             OR (block_edge.blocker_id = c.user_id AND block_edge.blocked_id = p_viewer_id)
        )
      )
  );
$can_view_comment$;

REVOKE ALL ON FUNCTION private.can_interact_with_post_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.can_view_comment_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.authorize_post_access_v1(
  p_post_id text,
  p_viewer_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $authorize_post$
DECLARE
  v_post public.posts%ROWTYPE;
BEGIN
  IF p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  IF NOT private.can_view_post_v1(p_post_id, p_viewer_id) THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  SELECT * INTO v_post
  FROM public.posts
  WHERE id = p_post_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  RETURN jsonb_build_object(
    'authorized', true,
    'postId', v_post.id,
    'authorId', v_post.user_id,
    'visibility', v_post.visibility,
    'communityId', v_post.community_id
  );
END
$authorize_post$;

CREATE OR REPLACE FUNCTION public.authorize_comment_access_v1(
  p_comment_id text,
  p_viewer_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $authorize_comment$
DECLARE
  v_comment public.comments%ROWTYPE;
  v_post public.posts%ROWTYPE;
BEGIN
  IF p_viewer_id IS NULL
     OR p_comment_id IS NULL
     OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  IF NOT private.can_view_comment_v1(p_comment_id, p_viewer_id) THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  SELECT * INTO v_comment
  FROM public.comments
  WHERE id = p_comment_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  SELECT * INTO v_post
  FROM public.posts
  WHERE id = v_comment.post_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  RETURN jsonb_build_object(
    'authorized', true,
    'commentId', v_comment.id,
    'postId', v_post.id,
    'commentAuthorId', v_comment.user_id,
    'postAuthorId', v_post.user_id,
    'visibility', v_post.visibility,
    'communityId', v_post.community_id,
    'isDeleted', v_comment.deleted_at IS NOT NULL
  );
END
$authorize_comment$;

CREATE OR REPLACE FUNCTION public.create_post_comment_idempotent(
  p_user_id uuid,
  p_comment_id text,
  p_post_id text,
  p_parent_id text,
  p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_comment$
DECLARE
  v_comment public.comments%ROWTYPE;
BEGIN
  IF p_user_id IS NULL
     OR p_comment_id IS NULL OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR (p_parent_id IS NOT NULL AND p_parent_id !~ '^[A-Za-z0-9_-]{1,120}$')
     OR p_content IS NULL OR char_length(btrim(p_content)) < 1
     OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment' USING ERRCODE = '22023';
  END IF;

  -- Lock order is post then comment for all comment lifecycle functions.
  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND OR NOT private.can_interact_with_post_v1(p_post_id, p_user_id) THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_comment FROM public.comments
    WHERE id = p_comment_id FOR UPDATE;
  IF FOUND THEN
    IF v_comment.user_id IS DISTINCT FROM p_user_id
       OR v_comment.post_id IS DISTINCT FROM p_post_id
       OR v_comment.parent_id IS DISTINCT FROM p_parent_id
       OR v_comment.content IS DISTINCT FROM btrim(p_content) THEN
      RAISE EXCEPTION 'Comment ID already belongs to a different operation'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
      'authorId', v_comment.user_id, 'content', v_comment.content,
      'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
      'editedAt', CASE WHEN v_comment.edited_at IS NULL THEN null
        ELSE (extract(epoch from v_comment.edited_at) * 1000)::bigint END,
      'isDeleted', v_comment.deleted_at IS NOT NULL,
      'isPinned', v_comment.is_pinned,
      'replayed', true
    );
  END IF;

  IF p_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.comments
      WHERE id = p_parent_id AND post_id = p_post_id AND deleted_at IS NULL
      FOR SHARE;
    IF NOT FOUND OR NOT private.can_view_comment_v1(p_parent_id, p_user_id) THEN
      RAISE EXCEPTION 'Parent comment not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  INSERT INTO public.comments(id, post_id, parent_id, user_id, content)
    VALUES (p_comment_id, p_post_id, p_parent_id, p_user_id, btrim(p_content))
    RETURNING * INTO v_comment;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', false, 'isPinned', false, 'replayed', false
  );
END;
$create_comment$;

CREATE OR REPLACE FUNCTION public.edit_post_comment(
  p_user_id uuid, p_comment_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $edit_comment$
DECLARE
  v_post_id text;
  v_comment public.comments%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL OR p_content IS NULL
     OR char_length(btrim(p_content)) < 1 OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment update' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;
  IF NOT FOUND OR NOT private.can_interact_with_post_v1(v_post_id, p_user_id) THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND OR v_comment.deleted_at IS NOT NULL OR NOT private.can_view_comment_v1(p_comment_id, p_user_id) THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.comments SET content = btrim(p_content), edited_at = now()
    WHERE id = p_comment_id RETURNING * INTO v_comment;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', (extract(epoch from v_comment.edited_at) * 1000)::bigint,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$edit_comment$;

CREATE OR REPLACE FUNCTION public.restore_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $restore_comment$
DECLARE
  v_post_id text;
  v_comment public.comments%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment restore' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;
  IF NOT FOUND OR NOT private.can_interact_with_post_v1(v_post_id, p_user_id) THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;

  IF v_comment.deleted_at IS NOT NULL THEN
    UPDATE public.comments SET deleted_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
  END IF;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', CASE WHEN v_comment.edited_at IS NULL THEN null
      ELSE (extract(epoch from v_comment.edited_at) * 1000)::bigint END,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$restore_comment$;

CREATE OR REPLACE FUNCTION public.toggle_post_comment_pin(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $pin_comment$
DECLARE
  v_post_id text;
  v_parent_id text;
  v_is_pinned boolean;
  v_author_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid pin request' USING ERRCODE = '22023';
  END IF;

  SELECT post_id, parent_id INTO v_post_id, v_parent_id
    FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL;
  IF NOT FOUND OR v_parent_id IS NULL THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT user_id INTO v_author_id FROM public.posts WHERE id = v_post_id FOR UPDATE;
  IF NOT FOUND OR NOT private.can_interact_with_post_v1(v_post_id, p_user_id) THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_author_id <> p_user_id THEN
    RAISE EXCEPTION 'Post author permission required' USING ERRCODE = '42501';
  END IF;

  SELECT is_pinned INTO v_is_pinned
    FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND OR NOT private.can_view_comment_v1(p_comment_id, p_user_id) THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.comments SET is_pinned = false
    WHERE post_id = v_post_id AND parent_id IS NOT DISTINCT FROM v_parent_id AND is_pinned;
  IF NOT v_is_pinned THEN
    UPDATE public.comments SET is_pinned = true WHERE id = p_comment_id;
  END IF;

  RETURN jsonb_build_object('commentId', p_comment_id, 'isPinned', NOT v_is_pinned);
END;
$pin_comment$;

CREATE OR REPLACE FUNCTION public.get_own_binary_comment_vote(
  p_user_id uuid,
  p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $get_binary_vote$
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
  IF NOT FOUND OR NOT private.can_view_comment_v1(p_comment_id, p_user_id) THEN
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
$get_binary_vote$;

CREATE OR REPLACE FUNCTION public.set_binary_comment_vote(
  p_user_id uuid,
  p_comment_id text,
  p_desired_direction text,
  p_expected_revision bigint,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $set_binary_vote$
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
  IF NOT FOUND OR NOT private.can_view_comment_v1(p_comment_id, p_user_id) THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF v_comment_author_id = p_user_id THEN
    RAISE EXCEPTION 'Self-voting on a comment is not allowed' USING ERRCODE = '42501';
  END IF;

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

  IF v_current_direction IS NOT NULL
     AND p_desired_direction IS NOT NULL
     AND v_current_direction IS DISTINCT FROM p_desired_direction THEN
    RAISE EXCEPTION 'Remove your current comment vote before changing direction'
      USING ERRCODE = 'P1001';
  END IF;

  IF v_current_direction IS NOT DISTINCT FROM p_desired_direction THEN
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
$set_binary_vote$;

REVOKE ALL ON FUNCTION public.authorize_post_access_v1(text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_post_access_v1(text, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.authorize_comment_access_v1(text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_comment_access_v1(text, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.create_post_comment_idempotent(uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_post_comment_idempotent(uuid, text, text, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.edit_post_comment(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_post_comment(uuid, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.restore_post_comment(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_post_comment(uuid, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.toggle_post_comment_pin(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.toggle_post_comment_pin(uuid, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.get_own_binary_comment_vote(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_own_binary_comment_vote(uuid, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.set_binary_comment_vote(uuid, text, text, bigint, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_binary_comment_vote(uuid, text, text, bigint, uuid)
  TO service_role;

COMMIT;
