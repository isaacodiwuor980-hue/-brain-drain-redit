-- Repair the Supabase comment lifecycle counter and make comment creation
-- safe to reconcile after an uncertain client response.
--
-- The base schema has comments_count_sync AFTER INSERT OR DELETE. Migration
-- 0020's create_post_comment also incremented comment_count manually, so a new
-- comment can be counted twice. The original trigger also counted tombstoned
-- rows, while delete/restore RPCs adjusted the counter manually. Recalculate
-- from visible rows on insert/delete/tombstone/restore and remove duplicate
-- manual counter mutations from every lifecycle RPC.
--
-- The new idempotent create RPC accepts a client-generated stable text ID.
-- Retrying the same ID and identical owned payload returns the existing row;
-- reusing an ID for different content/ownership is a conflict. This permits a
-- caller to reconcile a lost response without blind replay or duplicate
-- comments. Confidential/device-only comments must not call this RPC.
--
-- This is a forward migration source only. It has not been applied to staging
-- or production in this session.

CREATE OR REPLACE FUNCTION public.update_post_comment_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affected_post_id text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    affected_post_id := OLD.post_id;
    UPDATE public.posts
       SET comment_count = (
         SELECT count(*)::integer
           FROM public.comments c
          WHERE c.post_id = affected_post_id
            AND c.deleted_at IS NULL
       )
     WHERE id = affected_post_id;
    RETURN OLD;
  END IF;

  affected_post_id := NEW.post_id;
  UPDATE public.posts
     SET comment_count = (
       SELECT count(*)::integer
         FROM public.comments c
        WHERE c.post_id = affected_post_id
          AND c.deleted_at IS NULL
     )
   WHERE id = affected_post_id;

  IF TG_OP = 'UPDATE' AND OLD.post_id IS DISTINCT FROM NEW.post_id THEN
    affected_post_id := OLD.post_id;
    UPDATE public.posts
       SET comment_count = (
         SELECT count(*)::integer
           FROM public.comments c
          WHERE c.post_id = affected_post_id
            AND c.deleted_at IS NULL
       )
     WHERE id = affected_post_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS comments_count_sync ON public.comments;
CREATE TRIGGER comments_count_sync
  AFTER INSERT OR DELETE OR UPDATE OF deleted_at, post_id
  ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION public.update_post_comment_count();

REVOKE ALL ON FUNCTION public.update_post_comment_count()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS idx_comments_active_post
  ON public.comments(post_id)
  WHERE deleted_at IS NULL;

-- The staging catalog confirmed this index duplicates the base
-- comments_parent_idx on (parent_id). Keep the original canonical index.
DROP INDEX IF EXISTS public.idx_comments_parent_id;

-- Force all comment writes through the ownership-checked RPCs above.
-- Reads retain the existing RLS/public-comment policy; no browser role or the
-- API service role can bypass the atomic lifecycle functions with direct DML.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.comments FROM PUBLIC, anon, authenticated, service_role;

-- Keep the legacy server-generated ID signature, but rely exclusively on the
-- trigger for comment_count. New clients should use the idempotent function.
CREATE OR REPLACE FUNCTION public.create_post_comment(
  p_user_id uuid, p_post_id text, p_parent_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_post_id IS NULL OR p_post_id = ''
     OR p_content IS NULL OR char_length(btrim(p_content)) < 1
     OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.comments
      WHERE id = p_parent_id AND post_id = p_post_id AND deleted_at IS NULL
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent comment not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  INSERT INTO public.comments(id, post_id, parent_id, user_id, content)
    VALUES (gen_random_uuid()::text, p_post_id, p_parent_id, p_user_id, btrim(p_content))
    RETURNING * INTO v_comment;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_post_comment_idempotent(
  p_user_id uuid,
  p_comment_id text,
  p_post_id text,
  p_parent_id text,
  p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_comment public.comments%rowtype;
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
  IF NOT FOUND THEN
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
    IF NOT FOUND THEN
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
$$;

CREATE OR REPLACE FUNCTION public.edit_post_comment(
  p_user_id uuid, p_comment_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_comment public.comments%rowtype;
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

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND OR v_comment.deleted_at IS NOT NULL THEN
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
$$;

CREATE OR REPLACE FUNCTION public.delete_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment deletion' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;

  IF v_comment.deleted_at IS NULL THEN
    -- Keep the original body for an authenticated owner restore.
    UPDATE public.comments SET deleted_at = now(), edited_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
    -- comments_count_sync recalculates the visible count exactly once.
  END IF;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', '[deleted]',
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', true, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment restore' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;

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
    -- comments_count_sync recalculates the visible count exactly once.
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
$$;

CREATE OR REPLACE FUNCTION public.toggle_post_comment_pin(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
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
  IF NOT FOUND OR v_author_id <> p_user_id THEN
    RAISE EXCEPTION 'Post author permission required' USING ERRCODE = '42501';
  END IF;

  SELECT is_pinned INTO v_is_pinned
    FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.comments SET is_pinned = false
    WHERE post_id = v_post_id AND parent_id IS NOT DISTINCT FROM v_parent_id AND is_pinned;
  IF NOT v_is_pinned THEN
    UPDATE public.comments SET is_pinned = true WHERE id = p_comment_id;
  END IF;

  RETURN jsonb_build_object('commentId', p_comment_id, 'isPinned', NOT v_is_pinned);
END;
$$;

-- The old server-generated-ID function is deliberately retired. New writes
-- must use the stable-ID idempotent function so uncertain responses can be
-- reconciled without creating duplicate comments.
REVOKE ALL ON FUNCTION public.create_post_comment(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_post_comment_idempotent(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.edit_post_comment(uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_post_comment(uuid,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_post_comment(uuid,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toggle_post_comment_pin(uuid,text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_post_comment_idempotent(uuid,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.edit_post_comment(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_post_comment(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_post_comment(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.toggle_post_comment_pin(uuid,text) TO service_role;
