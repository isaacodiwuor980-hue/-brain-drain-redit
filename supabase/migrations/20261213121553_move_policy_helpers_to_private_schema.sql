-- Move policy-only SECURITY DEFINER helpers out of PostgREST's public schema.
--
-- These helpers are referenced by existing RLS policies. ALTER FUNCTION SET
-- SCHEMA preserves the function OID, so dependent policies continue to work.
-- The private schema is intentionally not part of Supabase's default exposed
-- PostgREST schemas. Authenticated retains EXECUTE only for policy evaluation;
-- anon and PUBLIC receive neither schema usage nor function execution.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

DO $migration$
BEGIN
  IF pg_catalog.to_regprocedure('public.is_community_admin(text)') IS NOT NULL THEN
    ALTER FUNCTION public.is_community_admin(text) SET SCHEMA private;
  END IF;

  IF pg_catalog.to_regprocedure('public.is_moderator()') IS NOT NULL THEN
    ALTER FUNCTION public.is_moderator() SET SCHEMA private;
  END IF;

  IF pg_catalog.to_regprocedure('private.is_community_admin(text)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION private.is_community_admin(text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION private.is_community_admin(text) TO authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('private.is_moderator()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION private.is_moderator() FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION private.is_moderator() TO authenticated;
  END IF;
END
$migration$;

COMMIT;
