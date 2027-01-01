-- PostgREST treats SQLSTATE 40001 as a transaction serialization failure and
-- retries the request without limit. Our functions raise it for a stale
-- revision, which can never succeed on retry, so one outdated request keeps a
-- database connection busy. PT409 is returned to the caller once, as HTTP 409.
--
-- Only the raised error code changes. CREATE OR REPLACE keeps each function's
-- owner and grants. Safe to run more than once.
BEGIN;

DO $rewrite$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT p.oid
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'private')
       AND p.prokind = 'f'
       AND p.prosrc ~* 'ERRCODE\s*=\s*''40001'''
  LOOP
    EXECUTE regexp_replace(
      pg_get_functiondef(target.oid),
      'ERRCODE\s*=\s*''40001''', 'ERRCODE = ''PT409''', 'gi'
    );
  END LOOP;
END;
$rewrite$;

NOTIFY pgrst, 'reload schema';

COMMIT;
