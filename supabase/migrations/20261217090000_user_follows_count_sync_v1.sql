-- Keep profiles.follower_count / profiles.following_count consistent with the
-- UUID-native follow graph (public.user_follows, migration 0028).
--
-- Before this migration only the legacy `public.follows` table had counter and
-- notification triggers (`follow_counts_sync` / `notify_follow_created`, see
-- supabase/primary-history/20261105081903_03_counters_notifications_search.sql).
-- The UUID-native graph that set_user_follow_v1 writes had NO trigger, so
-- /api/discover/follower-count, /api/me/profile and every people-search /
-- Following projection returned a stale (usually 0) count after a follow.
--
-- This migration is additive:
--   * recomputes counts for every existing profile from its own graph rows,
--     fixing rows that already drifted (capped at 0, never negative);
--   * installs one AFTER INSERT/DELETE trigger on public.user_follows that
--     recomputes both endpoints from COUNT(*) instead of incrementing, so a
--     retried or concurrently-deleted edge can never drift the counter;
--   * serializes recomputation per profile with a transaction-scoped advisory
--     lock (endpoints locked in ascending id order so the two updates cannot
--     deadlock). Without it, two concurrent follows into the same target each
--     count the pre-commit state and both write the lower number, drifting
--     the counter; waiting on the lock also gives the recompute a snapshot
--     that includes the winner's committed row;
--   * grants EXECUTE on the trigger function to service_role only (the
--     function is SECURITY DEFINER, owned by the runner, and trigger-only —
--     browser roles must not be able to invoke it directly).
--
-- Do not add a notifications INSERT here: shared notification delivery is
-- paused pending its release gates; only counts are derived data.
--
-- Safe to replay: SET-based recomputation is idempotent, and the trigger is
-- dropped and recreated.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.user_follows') IS NULL THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires public.user_follows';
  END IF;
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires public.profiles';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.profiles'::regclass
       AND attname = 'follower_count'
       AND attnum > 0 AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.profiles'::regclass
       AND attname = 'following_count'
       AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires profiles.follower_count and profiles.following_count';
  END IF;
END $$;

-- Recompute both counters from the graph for every profile that exists in it.
-- A profile may legitimately be missing for an auth user, so counts are only
-- updated where a profiles row exists (UPDATE ... FROM skips missing rows).
UPDATE public.profiles AS p
   SET follower_count = (
         SELECT count(*)::integer FROM public.user_follows uf
          WHERE uf.following_id = p.id
       ),
       following_count = (
         SELECT count(*)::integer FROM public.user_follows uf
          WHERE uf.follower_id = p.id
       )
 WHERE p.follower_count IS DISTINCT FROM (
         SELECT count(*)::integer FROM public.user_follows uf
          WHERE uf.following_id = p.id
       )
    OR p.following_count IS DISTINCT FROM (
         SELECT count(*)::integer FROM public.user_follows uf
          WHERE uf.follower_id = p.id
       );

CREATE OR REPLACE FUNCTION public.sync_user_follow_counts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  follower uuid;
  following uuid;
  first_id uuid;
  second_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    follower := OLD.follower_id;
    following := OLD.following_id;
  ELSE
    follower := NEW.follower_id;
    following := NEW.following_id;
  END IF;

  -- Lock both endpoint profiles in ascending id order before recomputing.
  -- Concurrent follows into the same target serialize here instead of both
  -- counting the pre-commit state and writing the lower number; the wait also
  -- makes the following UPDATE's snapshot include the winner's committed row.
  IF follower IS NOT NULL AND following IS NOT NULL THEN
    IF follower < following THEN
      first_id := follower;
      second_id := following;
    ELSE
      first_id := following;
      second_id := follower;
    END IF;
  ELSIF follower IS NOT NULL THEN
    first_id := follower;
  ELSE
    first_id := following;
  END IF;

  IF first_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('user_follow_counts:' || first_id::text, 0)
    );
  END IF;
  IF second_id IS NOT NULL AND second_id <> first_id THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('user_follow_counts:' || second_id::text, 0)
    );
  END IF;

  -- Recompute from COUNT(*) rather than incrementing: idempotent under
  -- replayed/duplicate events and never negative.
  IF follower IS NOT NULL THEN
    UPDATE public.profiles
       SET following_count = (
             SELECT count(*)::integer FROM public.user_follows
              WHERE follower_id = follower
           )
     WHERE id = follower;
  END IF;

  IF following IS NOT NULL THEN
    UPDATE public.profiles
       SET follower_count = (
             SELECT count(*)::integer FROM public.user_follows
              WHERE following_id = following
           )
     WHERE id = following;
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_user_follow_counts()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_user_follow_counts() TO service_role;

DROP TRIGGER IF EXISTS user_follow_counts_sync ON public.user_follows;
CREATE TRIGGER user_follow_counts_sync
  AFTER INSERT OR DELETE ON public.user_follows
  FOR EACH ROW EXECUTE FUNCTION public.sync_user_follow_counts();

COMMIT;
