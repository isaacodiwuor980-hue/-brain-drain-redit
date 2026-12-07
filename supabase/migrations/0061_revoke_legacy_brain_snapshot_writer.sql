-- The mounted Brain API is fail-closed because save_brain_atomic lacks
-- expected revisions, durable retry receipts and full rich-model round-trip.
-- Revoke its last service-role execution grant so stale API processes cannot
-- bypass the route kill switch. Preserve the function and all Brain/node rows
-- for audit and future migration; this migration does not drop or rewrite data.

DO $revoke_legacy_brain_writer$
BEGIN
  IF to_regprocedure('public.save_brain_atomic(uuid,jsonb,jsonb)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.save_brain_atomic(uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$revoke_legacy_brain_writer$;
