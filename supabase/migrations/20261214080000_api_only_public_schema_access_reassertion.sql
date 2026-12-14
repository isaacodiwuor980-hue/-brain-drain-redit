-- Reassert the API-only public-schema boundary on projects whose live
-- migration history predates the common browser-access revocation.
--
-- The browser uses Supabase Auth and the same-origin application API. The
-- API server is the only application component that accesses public-schema
-- data through its server-only Supabase service-role client. This migration
-- deliberately preserves every existing service_role table/sequence grant;
-- it only removes PUBLIC/anon/authenticated access and hardens future
-- postgres-owned tables/sequences. Storage and Supabase Auth schemas are not
-- changed.
--
-- This is forward-only and safe to run on both the primary schema and staging:
-- REVOKE operations are idempotent and do not mutate application rows.
--
-- Scope: the connected migration runner can alter postgres-owned default
-- privileges, but it is not a member of supabase_admin. Consequently the
-- separate supabase_admin default ACL is not rewritten here. The public
-- schema USAGE revocation is the hard boundary for anon/authenticated roles,
-- including objects later created under that owner. A distinct admin-plane
-- cleanup is still required to remove those latent per-object defaults.

BEGIN;

REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;

-- Table-level REVOKE does not remove independently granted column privileges.
-- Revoke them explicitly so no column ACL remains as a future foot-gun.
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
      AND c.relkind IN ('r', 'p')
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

-- Preserve existing service_role function grants unchanged. Do not grant
-- EXECUTE across the entire function schema: some functions are deliberately
-- restricted more tightly than ordinary application RPCs.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;

GRANT USAGE ON SCHEMA public TO service_role;

COMMIT;
