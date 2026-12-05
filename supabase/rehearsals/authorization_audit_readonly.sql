-- READ-ONLY authorization inventory for the connected Supabase project.
-- Run with a database role authorized to inspect catalogs and role privileges.
-- This script reads catalog metadata only; it does not read application rows,
-- create objects, change grants, enable RLS, or apply migrations.
--
-- Use this in an approved maintenance window and save the result with the
-- deployment review. Missing rows/privilege visibility may indicate that the
-- executing role cannot inspect all metadata; do not interpret missing output
-- as proof of safety. This is not a substitute for isolated anon/authenticated
-- two-account tests or a backup/restore drill.

BEGIN TRANSACTION READ ONLY;

-- 1. Confirm which database/role is being inspected.
SELECT
  current_database() AS database_name,
  current_user AS executing_role,
  session_user AS session_role,
  current_setting('server_version') AS postgres_version;

-- 2. Public schema access for client and server roles.
SELECT
  n.nspname AS schema_name,
  r.rolname AS role_name,
  has_schema_privilege(r.rolname, n.oid, 'USAGE') AS can_use_schema,
  has_schema_privilege(r.rolname, n.oid, 'CREATE') AS can_create_in_schema
FROM pg_namespace n
CROSS JOIN pg_roles r
WHERE n.nspname IN ('public', 'private', 'storage')
  AND r.rolname IN ('anon', 'authenticated', 'service_role')
ORDER BY n.nspname, r.rolname;

-- 3. Table-level privileges and RLS state for every public table/partition.
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  pg_get_userbyid(c.relowner) AS owner_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
  has_table_privilege('anon', c.oid, 'INSERT') AS anon_insert,
  has_table_privilege('anon', c.oid, 'UPDATE') AS anon_update,
  has_table_privilege('anon', c.oid, 'DELETE') AS anon_delete,
  has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select,
  has_table_privilege('authenticated', c.oid, 'INSERT') AS authenticated_insert,
  has_table_privilege('authenticated', c.oid, 'UPDATE') AS authenticated_update,
  has_table_privilege('authenticated', c.oid, 'DELETE') AS authenticated_delete,
  has_table_privilege('service_role', c.oid, 'SELECT') AS service_role_select,
  has_table_privilege('service_role', c.oid, 'INSERT') AS service_role_insert,
  has_table_privilege('service_role', c.oid, 'UPDATE') AS service_role_update,
  has_table_privilege('service_role', c.oid, 'DELETE') AS service_role_delete,
  has_table_privilege('service_role', c.oid, 'TRUNCATE') AS service_role_truncate
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
ORDER BY c.relname;

-- 4. Column-level grants can survive a table-level REVOKE; list them separately.
SELECT
  table_schema,
  table_name,
  column_name,
  grantee,
  privilege_type,
  is_grantable
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY table_name, column_name, grantee, privilege_type;

-- 5. Effective RLS policy definitions. A policy is not proof that a
-- service_role request is scoped; the service-role bypass role skips RLS.
SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname IN ('public', 'storage')
ORDER BY schemaname, tablename, policyname;

-- 6. SECURITY DEFINER functions, owners, fixed search_path and effective
-- EXECUTE privilege. Any service-role callable function must validate the
-- mapped caller UUID and each owner/participant itself.
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS identity_arguments,
  pg_get_userbyid(p.proowner) AS owner_name,
  p.prosecdef AS security_definer,
  p.proconfig AS function_settings,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
  AND p.prokind IN ('f', 'p')
ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid);

-- 7. All non-internal triggers and their definitions. SECURITY DEFINER
-- trigger functions and triggers that change visibility, counts, or ownership
-- must be reviewed with their function body and target table.
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS trigger_enabled,
  pg_get_triggerdef(t.oid, true) AS trigger_definition,
  p.proname AS trigger_function,
  p.prosecdef AS trigger_function_security_definer,
  pg_get_userbyid(p.proowner) AS trigger_function_owner
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND n.nspname IN ('public', 'storage')
ORDER BY n.nspname, c.relname, t.tgname;

-- 8. Default privileges may grant access to objects created after the audited
-- migrations. Review all role-specific defaults for public/private schemas.
SELECT
  pg_get_userbyid(d.defaclrole) AS grantor,
  COALESCE(n.nspname, '<all schemas>') AS schema_name,
  d.defaclobjtype AS object_type,
  d.defaclacl AS default_acl
FROM pg_default_acl d
LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
ORDER BY grantor, schema_name, object_type;

-- 9. Role memberships can expand effective privileges beyond direct GRANTs.
SELECT
  parent.rolname AS granted_role,
  member.rolname AS member_role,
  grantor.rolname AS grantor_role,
  m.admin_option,
  m.inherit_option,
  m.set_option
FROM pg_auth_members m
JOIN pg_roles parent ON parent.oid = m.roleid
JOIN pg_roles member ON member.oid = m.member
JOIN pg_roles grantor ON grantor.oid = m.grantor
WHERE parent.rolname IN ('anon', 'authenticated', 'service_role')
   OR member.rolname IN ('anon', 'authenticated', 'service_role')
ORDER BY parent.rolname, member.rolname;

ROLLBACK;
