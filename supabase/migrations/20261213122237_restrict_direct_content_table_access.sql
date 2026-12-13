-- Make sensitive public-schema content API-server-only until a complete
-- audience/visibility and two-account authorization model is deployed.
--
-- The browser uses Supabase Auth REST only. Application data access goes
-- through the API server, whose Supabase client uses the service-role key.
-- Service-role grants are preserved explicitly; direct anon/authenticated
-- PostgREST table access is removed. RLS remains enabled as defense in depth.
--
-- This is deliberately fail-closed. Shared feed, comments, reactions, profile
-- discovery and Circle reads must use their reviewed API routes. Do not enable
-- direct browser table access until the per-row audience model is implemented.

BEGIN;

DO $migration$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    DROP POLICY IF EXISTS "profiles are readable by everyone" ON public.profiles;
  END IF;
  IF to_regclass('public.posts') IS NOT NULL THEN
    DROP POLICY IF EXISTS "posts are readable by everyone" ON public.posts;
  END IF;
  IF to_regclass('public.comments') IS NOT NULL THEN
    DROP POLICY IF EXISTS "comments are readable by everyone" ON public.comments;
  END IF;
  IF to_regclass('public.reactions') IS NOT NULL THEN
    DROP POLICY IF EXISTS "reactions are readable by everyone" ON public.reactions;
  END IF;
  IF to_regclass('public.communities') IS NOT NULL THEN
    DROP POLICY IF EXISTS "communities are readable by everyone" ON public.communities;
  END IF;
  IF to_regclass('public.community_members') IS NOT NULL THEN
    DROP POLICY IF EXISTS "community members are readable by everyone" ON public.community_members;
  END IF;
END
$migration$;

REVOKE ALL PRIVILEGES ON TABLE
  public.profiles,
  public.posts,
  public.comments,
  public.reactions,
  public.communities,
  public.community_members
FROM PUBLIC, anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE
  public.profiles,
  public.posts,
  public.comments,
  public.reactions,
  public.communities,
  public.community_members
TO service_role;

COMMIT;
