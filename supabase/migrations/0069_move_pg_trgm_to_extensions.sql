-- Keep pg_trgm objects out of the exposed public schema.
--
-- The live primary schema uses pg_trgm only through existing index operator
-- classes; no public application function or view references its functions.
-- ALTER EXTENSION preserves object OIDs, so existing trigram indexes remain
-- valid. Supabase's standard extensions schema already exists on both targets.

BEGIN;

DO $migration$
DECLARE
  v_schema text;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_catalog.pg_extension e
  JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF v_schema = 'public' THEN
    ALTER EXTENSION pg_trgm SET SCHEMA extensions;
  END IF;
END
$migration$;

COMMIT;
