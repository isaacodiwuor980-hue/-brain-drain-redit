-- app_admins is read by server-side admin checks using service_role.
-- The table has RLS enabled and intentionally no browser policies. Remove
-- stale browser grants as defense in depth; preserve the server-only grant.
DO $migration$
BEGIN
  IF to_regclass('public.app_admins') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.app_admins FROM PUBLIC, anon, authenticated;
    IF has_table_privilege('anon', 'public.app_admins', 'SELECT,INSERT,UPDATE,DELETE')
      OR has_table_privilege('authenticated', 'public.app_admins', 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Browser DML privileges remain on public.app_admins';
    END IF;
  END IF;
END
$migration$;
