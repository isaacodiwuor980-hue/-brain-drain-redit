-- Remove direct browser-role access from existing public-schema objects.
--
-- Supabase requires USAGE on the public schema for its Data API/service
-- connections. Do not revoke schema USAGE from PUBLIC, anon, or authenticated:
-- doing so can break PostgREST, Auth/Storage/Realtime integrations and other
-- Supabase-managed services. Restrict the objects themselves instead.
--
-- The browser application uses Supabase Auth and the same-origin application
-- API. Application data access is server-side through a server-only
-- service_role client. Any direct Data API access from anon/authenticated to
-- public tables, sequences, and existing RPCs is therefore not required.
--
-- This migration affects existing public objects and future objects created
-- by postgres. Default ACLs owned by supabase_admin cannot be changed by the
-- connected postgres runner because it is not a member of that role. That
-- owner-specific residual must remain a release gate until an authorized
-- supabase_admin migration/administrative path handles it.
--
-- New public RPCs must explicitly grant EXECUTE to service_role (and must not
-- grant it to browser roles) in the same migration that creates the function.
-- The global postgres default revocation below removes PostgreSQL's default
-- PUBLIC EXECUTE on future postgres-created functions in every schema.

BEGIN;

-- Keep Supabase's required schema visibility intact.
GRANT USAGE ON SCHEMA public TO PUBLIC;
GRANT USAGE ON SCHEMA public TO service_role;

-- Existing table/view/partition privileges.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;

-- A table-level revoke does not remove independently granted column ACLs.
-- Revoke only the remaining explicit column grants as defense in depth.
DO $acl$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT
      n.nspname AS schema_name,
      c.relname AS table_name,
      string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) AS column_names
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND a.attnum > 0
      AND NOT a.attisdropped
    GROUP BY n.nspname, c.relname
  LOOP
    EXECUTE format(
      'REVOKE ALL (%s) ON TABLE %I.%I FROM PUBLIC, anon, authenticated',
      target.column_names,
      target.schema_name,
      target.table_name
    );
  END LOOP;
END
$acl$;

REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public
  FROM PUBLIC, anon, authenticated;

-- Future tables/sequences created by postgres remain API-service accessible
-- but are not directly available to browser roles.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. A
-- per-schema REVOKE cannot subtract a global default grant, so revoke it
-- globally for functions created by postgres. Also remove any schema-specific
-- direct defaults for anon/authenticated. Each new API RPC must explicitly
-- GRANT EXECUTE TO service_role in its own migration.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

COMMIT;
