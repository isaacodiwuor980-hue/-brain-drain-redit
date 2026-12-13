-- Atomic Reddit-style comment lifecycle operations. All writes require the
-- server to verify the Supabase Auth session and pass auth.users.id.
ALTER TABLE public.comments
  ADD COLUMN IF NOT EXISTS is_pinned boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_comments_post_thread_order
  ON public.comments(post_id, parent_id, is_pinned DESC, created_at ASC, id ASC);

CREATE OR REPLACE FUNCTION public.create_post_comment(
  p_user_id uuid, p_post_id text, p_parent_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_post_id IS NULL OR p_post_id = '' OR p_content IS NULL OR
     char_length(btrim(p_content)) < 1 OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002'; END IF;
  IF p_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.comments
      WHERE id = p_parent_id AND post_id = p_post_id AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent comment not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  INSERT INTO public.comments(id, post_id, parent_id, user_id, content)
    VALUES (gen_random_uuid()::text, p_post_id, p_parent_id, p_user_id, btrim(p_content))
    RETURNING * INTO v_comment;
  UPDATE public.posts SET comment_count = comment_count + 1 WHERE id = p_post_id;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', false, 'isPinned', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_post_comment(
  p_user_id uuid, p_comment_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL OR p_content IS NULL OR
     char_length(btrim(p_content)) < 1 OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment update' USING ERRCODE = '22023';
  END IF;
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
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment deletion' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002'; END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;
  IF v_comment.deleted_at IS NULL THEN
    UPDATE public.comments SET deleted_at = now(), content = '[deleted]', edited_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
    UPDATE public.posts SET comment_count = greatest(0, comment_count - 1)
      WHERE id = v_comment.post_id;
  END IF;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', '[deleted]',
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', true, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.toggle_post_comment_pin(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_post_id text; v_parent_id text; v_is_pinned boolean; v_author_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid pin request' USING ERRCODE = '22023';
  END IF;
  SELECT post_id, parent_id, is_pinned INTO v_post_id, v_parent_id, v_is_pinned
    FROM public.comments WHERE id = p_comment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR v_parent_id IS NULL THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT user_id INTO v_author_id FROM public.posts WHERE id = v_post_id FOR UPDATE;
  IF NOT FOUND OR v_author_id <> p_user_id THEN
    RAISE EXCEPTION 'Post author permission required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.comments SET is_pinned = false
    WHERE post_id = v_post_id AND parent_id IS NOT DISTINCT FROM v_parent_id AND is_pinned;
  IF NOT v_is_pinned THEN
    UPDATE public.comments SET is_pinned = true WHERE id = p_comment_id;
  END IF;
  RETURN jsonb_build_object('commentId', p_comment_id, 'isPinned', NOT v_is_pinned);
END;
$$;

REVOKE ALL ON FUNCTION public.create_post_comment(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.edit_post_comment(uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_post_comment(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toggle_post_comment_pin(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_post_comment(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.edit_post_comment(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_post_comment(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.toggle_post_comment_pin(uuid,text) TO service_role;