-- Forward-only retention support for persistent TSRG feed snapshots.
-- No scheduler or paid infrastructure is required: each new snapshot performs
-- a bounded opportunistic cleanup, and service_role can invoke cleanup manually.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.tsrg_feed_snapshots') IS NULL
     OR to_regclass('public.tsrg_feed_snapshot_items') IS NULL THEN
    RAISE EXCEPTION 'PR #54 TSRG snapshot schema must be applied before snapshot retention';
  END IF;
END
$preflight$;

CREATE INDEX IF NOT EXISTS idx_tsrg_feed_snapshots_expiry_v1
  ON public.tsrg_feed_snapshots (expires_at ASC, id ASC);

CREATE OR REPLACE FUNCTION public.cleanup_expired_tsrg_feed_snapshots_v1(
  p_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $cleanup$
DECLARE
  v_deleted integer := 0;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 5000';
  END IF;

  WITH expired AS (
    SELECT id
    FROM public.tsrg_feed_snapshots
    WHERE expires_at <= now()
    ORDER BY expires_at ASC, id ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.tsrg_feed_snapshots AS snapshot
  USING expired
  WHERE snapshot.id = expired.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END
$cleanup$;

REVOKE ALL ON FUNCTION public.cleanup_expired_tsrg_feed_snapshots_v1(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_tsrg_feed_snapshots_v1(integer)
  TO service_role;

CREATE OR REPLACE FUNCTION private.cleanup_expired_tsrg_snapshots_after_insert_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $cleanup_trigger$
BEGIN
  -- Small bounded batch; SKIP LOCKED avoids contending with active readers.
  PERFORM public.cleanup_expired_tsrg_feed_snapshots_v1(100);
  RETURN NEW;
END
$cleanup_trigger$;

REVOKE ALL ON FUNCTION private.cleanup_expired_tsrg_snapshots_after_insert_v1()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_cleanup_expired_tsrg_snapshots_v1
  ON public.tsrg_feed_snapshots;

CREATE TRIGGER trg_cleanup_expired_tsrg_snapshots_v1
AFTER INSERT ON public.tsrg_feed_snapshots
FOR EACH ROW
EXECUTE FUNCTION private.cleanup_expired_tsrg_snapshots_after_insert_v1();

COMMIT;
