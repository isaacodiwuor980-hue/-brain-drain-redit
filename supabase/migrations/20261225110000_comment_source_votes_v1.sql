-- House / Mouth: one current choice per reader per comment. Source only; not
-- applied to any database by this change. Requires private.can_view_post_v1.
CREATE TABLE IF NOT EXISTS public.comment_source_votes (
  comment_id text NOT NULL REFERENCES public.comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('house', 'mouth')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);
ALTER TABLE public.comment_source_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.comment_source_votes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.comment_source_votes TO service_role;

-- p_source NULL removes the reader's choice. A hidden, deleted or unreadable
-- comment looks the same as a missing one.
CREATE OR REPLACE FUNCTION public.set_comment_source_vote_v1(
  p_user_id uuid, p_comment_id text, p_source text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_post text;
  v_author uuid;
BEGIN
  IF p_user_id IS NULL OR (p_source IS NOT NULL AND p_source NOT IN ('house', 'mouth')) THEN
    RAISE EXCEPTION 'invalid source vote' USING ERRCODE = '22023';
  END IF;

  SELECT post_id, user_id INTO v_post, v_author
    FROM public.comments WHERE id = p_comment_id AND deleted_at IS NULL;
  IF v_post IS NULL OR NOT private.can_view_post_v1(v_post, p_user_id)
     OR EXISTS (
       SELECT 1 FROM public.user_blocks
       WHERE (blocker_id = p_user_id AND blocked_id = v_author)
          OR (blocker_id = v_author AND blocked_id = p_user_id)
     ) THEN
    RETURN NULL;
  END IF;
  IF v_author = p_user_id THEN
    RAISE EXCEPTION 'authors cannot classify their own comment' USING ERRCODE = '22023';
  END IF;

  IF p_source IS NULL THEN
    DELETE FROM public.comment_source_votes WHERE comment_id = p_comment_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.comment_source_votes (comment_id, user_id, source)
    VALUES (p_comment_id, p_user_id, p_source)
    ON CONFLICT (comment_id, user_id) DO UPDATE SET source = excluded.source, updated_at = now();
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'houseVotes', count(*) FILTER (WHERE source = 'house'),
      'mouthVotes', count(*) FILTER (WHERE source = 'mouth'),
      'mine', p_source
    ) FROM public.comment_source_votes WHERE comment_id = p_comment_id
  );
END
$function$;
REVOKE ALL ON FUNCTION public.set_comment_source_vote_v1(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_comment_source_vote_v1(uuid, text, text) TO service_role;
