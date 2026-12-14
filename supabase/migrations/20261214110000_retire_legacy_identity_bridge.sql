-- Retire the empty, unused secondary-identity bridge.
--
-- Supabase Auth UUIDs are the only active application identity. The API
-- verifies Supabase Auth tokens directly and does not read or provision rows
-- in public.user_identity_map. Prior hardening removed browser access and
-- moved the legacy provisioner out of the exposed schema.
--
-- This migration is deliberately fail-closed:
--   * Take an ACCESS EXCLUSIVE lock before checking the row count. This closes
--     the insert-between-count-and-drop race.
--   * Abort if any mapping row remains.
--   * Drop functions only by their exact legacy signatures.
--   * Drop the table with RESTRICT, never CASCADE.
--   * Any unexpected dependency aborts the transaction.
--
-- Source-only until the project's exact migration ledger, backup/restore,
-- external writers and authorization state have been reviewed.

BEGIN;

DO $migration$
DECLARE
  v_mapping_count bigint;
BEGIN
  IF pg_catalog.to_regclass('public.user_identity_map') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.user_identity_map IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.user_identity_map'
      INTO v_mapping_count;

    IF v_mapping_count <> 0 THEN
      RAISE EXCEPTION
        'Legacy identity bridge contains % rows; cleanup stopped without deleting mappings',
        v_mapping_count
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF pg_catalog.to_regprocedure('public.provision_firebase_identity(text)') IS NOT NULL THEN
    EXECUTE 'DROP FUNCTION public.provision_firebase_identity(text)';
  END IF;

  IF pg_catalog.to_regprocedure('private.provision_firebase_identity(text)') IS NOT NULL THEN
    EXECUTE 'DROP FUNCTION private.provision_firebase_identity(text)';
  END IF;

  IF pg_catalog.to_regclass('public.user_identity_map') IS NOT NULL THEN
    EXECUTE 'DROP TABLE public.user_identity_map RESTRICT';
  END IF;
END
$migration$;

COMMIT;
