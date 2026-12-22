-- PROPOSAL ONLY — do not apply to connected projects until an owner-approved
-- maintenance window, privileged-role preflight, backup and signed-JWT acceptance.
--
-- Remove browser-role privileges from future objects created by supabase_admin.
-- This does not revoke grants on existing objects. The read-only catalog survey
-- found browser-role defaults in public, graphql_public and graphql, plus the
-- implicit PostgreSQL PUBLIC EXECUTE default for newly created functions.
--
-- Execute as supabase_admin or a database administrator that can alter defaults
-- for supabase_admin. Abort rather than silently applying only part of the fix.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
    RAISE EXCEPTION 'ACL preflight failed: role supabase_admin does not exist';
  END IF;
  IF NOT pg_has_role(current_user, 'supabase_admin', 'MEMBER')
     AND current_user <> 'supabase_admin'
     AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'ACL preflight failed: current role cannot alter supabase_admin default privileges';
  END IF;
END
$$;

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. This is a
-- global default and cannot be safely undone by a schema-only REVOKE.
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
  target_schema text;
BEGIN
  FOREACH target_schema IN ARRAY ARRAY['public', 'graphql_public', 'graphql'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = target_schema) THEN
      RAISE EXCEPTION 'ACL preflight failed: required schema % does not exist', target_schema;
    END IF;
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA %I REVOKE ALL PRIVILEGES ON TABLES FROM anon, authenticated',
      target_schema
    );
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA %I REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon, authenticated',
      target_schema
    );
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA %I REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated',
      target_schema
    );
  END LOOP;
END
$$;

DO $$
DECLARE
  leaked integer;
BEGIN
  SELECT count(*)
    INTO leaked
    FROM pg_default_acl d
    LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) x
    LEFT JOIN pg_roles grantee ON grantee.oid = x.grantee
   WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = 'supabase_admin')
     AND (
       (n.nspname IN ('public', 'graphql_public', 'graphql')
         AND grantee.rolname IN ('anon', 'authenticated'))
       OR (d.defaclobjtype = 'f' AND x.grantee = 0 AND x.privilege_type = 'EXECUTE')
     )
     AND d.defaclobjtype IN ('r', 'S', 'f');

  IF leaked <> 0 THEN
    RAISE EXCEPTION 'ACL postflight failed: % browser-role/PUBLIC default ACL entries remain', leaked;
  END IF;
END
$$;

COMMIT;
