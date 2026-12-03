-- Keep pgvector in Supabase's dedicated extensions schema and ensure
-- match_skills resolves the extension's operators regardless of where it was
-- installed by the historical bootstrap migration.
CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
DECLARE extension_schema text;
BEGIN
  SELECT n.nspname
    INTO extension_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'vector';

  IF extension_schema = 'public' THEN
    EXECUTE 'ALTER EXTENSION vector SET SCHEMA extensions';
  END IF;
END $$;

DO $$
DECLARE fn record;
BEGIN
  FOR fn IN
    SELECT n.nspname AS schema_name,
           p.proname AS function_name,
           pg_get_function_identity_arguments(p.oid) AS identity_arguments
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'match_skills'
  LOOP
    EXECUTE format(
      'ALTER FUNCTION %I.%I(%s) SET search_path = pg_catalog, extensions, public',
      fn.schema_name,
      fn.function_name,
      fn.identity_arguments
    );
  END LOOP;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    GRANT USAGE ON SCHEMA extensions TO authenticator;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA extensions TO service_role;
  END IF;
END $$;
