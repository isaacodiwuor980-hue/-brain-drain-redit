-- Restrict legacy SECURITY DEFINER RPC entry points on the primary schema.
--
-- The API server is the only application component that talks to Supabase and
-- authenticates with the service-role key. Current routes use the versioned
-- service-role RPC layer; these legacy public-schema functions are not part of
-- the active API contract. Trigger functions continue to run as trigger
-- invocations and do not require callers to have EXECUTE privilege.
--
-- is_community_admin(text) and is_moderator() remain executable by
-- authenticated because existing RLS policies call them. They are not exposed
-- to anon. All changes are privilege-only and reversible with GRANT.
--
-- The conditional lookup makes this forward migration safe on the newer
-- repository migration chain, where several legacy functions no longer exist.

BEGIN;

DO $migration$
DECLARE
  v_function regprocedure;
BEGIN
  FOR v_function IN
    SELECT p.oid::regprocedure
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND p.proname = ANY (ARRAY[
        'award_xp',
        'get_or_create_dm',
        'handle_new_community',
        'handle_new_user',
        'is_community_admin',
        'is_moderator',
        'mark_conversation_read',
        'notify_on_comment',
        'notify_on_follow',
        'notify_on_reaction',
        'prune_analytics',
        'record_brain_event',
        'refresh_brain_scores',
        'refresh_post_scores',
        'sync_community_member_count',
        'sync_follow_counts',
        'sync_post_repost_count',
        'sync_topic_follower_count',
        'update_post_comment_count'
      ])
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      v_function
    );
  END LOOP;

  IF pg_catalog.to_regprocedure('public.is_community_admin(text)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.is_community_admin(text) TO authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.is_moderator()') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.is_moderator() TO authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.touch_updated_at()') IS NOT NULL THEN
    ALTER FUNCTION public.touch_updated_at() SET search_path = pg_catalog;
  END IF;
END
$migration$;

COMMIT;
