-- Proposal only. Not applied. Apply in the owner's reviewed migration window.
--
-- Which commenters on a post voted the other way from the viewer. Used by the
-- API to choose a reading order; the ids are never sent to any client.
-- Returns nothing unless the viewer has voted and at least three commenters are
-- on the other side, so one person's vote cannot be picked out.
CREATE OR REPLACE FUNCTION public.debate_opposing_commenters_v1(p_post_id text, p_viewer_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH mine AS (
    SELECT r.reaction_type
    FROM public.reactions r
    WHERE r.target_type = 'post' AND r.target_id::text = p_post_id
      AND r.user_id = p_viewer_id AND r.reaction_type IN ('upvote', 'downvote')
    LIMIT 1
  ), opposing AS (
    SELECT DISTINCT r.user_id
    FROM public.reactions r
    CROSS JOIN mine
    WHERE r.target_type = 'post' AND r.target_id::text = p_post_id
      AND r.reaction_type IN ('upvote', 'downvote') AND r.reaction_type <> mine.reaction_type
      AND r.user_id <> p_viewer_id
      AND EXISTS (
        SELECT 1 FROM public.comments c
        WHERE c.post_id::text = p_post_id AND c.user_id = r.user_id
          AND c.parent_id IS NULL AND c.deleted_at IS NULL
      )
  )
  SELECT CASE WHEN count(*) >= 3 THEN jsonb_agg(user_id) ELSE '[]'::jsonb END FROM opposing
$$;

REVOKE ALL ON FUNCTION public.debate_opposing_commenters_v1(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.debate_opposing_commenters_v1(text, uuid) TO service_role;
