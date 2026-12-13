-- Disable the obsolete Firebase-subject identity provisioner.
--
-- Supabase Auth UUIDs are the sole active application identity. The API no
-- longer queries user_identity_map or provisions Firebase-linked shadow users.
-- Preserve the legacy table and function body for migration/audit traceability,
-- but move the provisioner out of the exposed schema and remove every runtime
-- EXECUTE grant. Revoke direct table access from all API roles as well.

BEGIN;

DO $migration$
BEGIN
  IF pg_catalog.to_regprocedure('public.provision_firebase_identity(text)') IS NOT NULL THEN
    ALTER FUNCTION public.provision_firebase_identity(text) SET SCHEMA private;
  END IF;

  IF pg_catalog.to_regprocedure('private.provision_firebase_identity(text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION private.provision_firebase_identity(text)
      FROM PUBLIC, anon, authenticated, service_role;
  END IF;

  IF pg_catalog.to_regclass('public.user_identity_map') IS NOT NULL THEN
    REVOKE ALL PRIVILEGES ON TABLE public.user_identity_map
      FROM PUBLIC, anon, authenticated, service_role;
  END IF;
END
$migration$;

COMMIT;
