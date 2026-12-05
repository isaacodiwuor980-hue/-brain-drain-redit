-- Restrict public profile access to safe display fields.
-- Applied to BRAIN-DRAIN-STAGING as migration version 20261204145221.
-- The authenticated API server retains full access through service_role.

DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Required public.profiles table is missing';
  END IF;
END
$$;

REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  username,
  display_name,
  bio,
  avatar_url,
  cover_url,
  category,
  pinned_details,
  tags,
  follower_count,
  following_count,
  created_at,
  updated_at
) ON TABLE public.profiles TO anon, authenticated;
