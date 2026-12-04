-- Correct reversible tombstone semantics for authenticated comments.
-- Keep the original comment body in storage; only return a tombstone to readers.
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
    UPDATE public.comments SET deleted_at = now(), edited_at = null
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

CREATE OR REPLACE FUNCTION public.restore_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment restore' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002'; END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;
  IF v_comment.deleted_at IS NOT NULL THEN
    UPDATE public.comments SET deleted_at = null WHERE id = p_comment_id RETURNING * INTO v_comment;
    UPDATE public.posts SET comment_count = comment_count + 1 WHERE id = v_comment.post_id;
  END IF;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', case when v_comment.edited_at is null then null else (extract(epoch from v_comment.edited_at) * 1000)::bigint end,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_post_comment(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_post_comment(uuid,text) TO service_role;