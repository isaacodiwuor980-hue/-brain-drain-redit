-- Mutual followers between a viewer and another account. Not applied to any
-- database by this change; the API route stays behind the Following gates.
--   youFollow / followsYou / mutual : the direct relationship
--   count / people                  : accounts the viewer follows that also
--                                     follow the target ("followed by ...")
-- Hidden (non-discoverable) accounts and either-direction blocks are excluded.
CREATE OR REPLACE FUNCTION public.get_mutual_followers_v1(
  p_viewer_id uuid,
  p_target_id uuid,
  p_limit integer DEFAULT 3
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_you boolean;
  v_them boolean;
  v_result jsonb;
BEGIN
  IF p_viewer_id IS NULL OR p_target_id IS NULL OR p_viewer_id = p_target_id
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'invalid mutual followers request' USING ERRCODE = '22023';
  END IF;

  -- A blocked or hidden account looks the same as a missing one.
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_target_id AND is_discoverable)
     OR EXISTS (
       SELECT 1 FROM public.user_blocks
        WHERE (blocker_id = p_viewer_id AND blocked_id = p_target_id)
           OR (blocker_id = p_target_id AND blocked_id = p_viewer_id)
     ) THEN
    RAISE EXCEPTION 'account unavailable' USING ERRCODE = 'P0002';
  END IF;

  v_you := EXISTS (SELECT 1 FROM public.user_follows
                    WHERE follower_id = p_viewer_id AND following_id = p_target_id);
  v_them := EXISTS (SELECT 1 FROM public.user_follows
                     WHERE follower_id = p_target_id AND following_id = p_viewer_id);

  WITH shared AS (
    SELECT p.id, p.username, p.display_name, p.avatar_url, mine.created_at
      FROM public.user_follows mine
      JOIN public.user_follows theirs
        ON theirs.follower_id = mine.following_id AND theirs.following_id = p_target_id
      JOIN public.profiles p ON p.id = mine.following_id AND p.is_discoverable
     WHERE mine.follower_id = p_viewer_id
       AND NOT EXISTS (
         SELECT 1 FROM public.user_blocks b
          WHERE (b.blocker_id = p_viewer_id AND b.blocked_id = p.id)
             OR (b.blocker_id = p.id AND b.blocked_id = p_viewer_id)
       )
  )
  SELECT jsonb_build_object(
    'youFollow', v_you,
    'followsYou', v_them,
    'mutual', v_you AND v_them,
    'count', (SELECT count(*) FROM shared),
    'people', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', s.id, 'username', s.username,
               'displayName', COALESCE(NULLIF(btrim(s.display_name), ''), s.username),
               'avatarUrl', s.avatar_url)
             ORDER BY s.created_at DESC, s.id)
        FROM (SELECT * FROM shared ORDER BY created_at DESC, id LIMIT p_limit) s
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_mutual_followers_v1(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_mutual_followers_v1(uuid, uuid, integer)
  TO service_role;
