-- Resolve an idempotent retry before recomputing the current candidate set.
-- This lets a client recover the same snapshot if its initial response was lost
-- or the page read failed after the snapshot transaction committed.
-- Service-role only; viewer identity is always supplied by verified API auth.

BEGIN;

CREATE OR REPLACE FUNCTION public.find_tsrg_feed_snapshot_v1(
  p_viewer_id uuid,
  p_request_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $find_snapshot$
DECLARE
  v_snapshot_id uuid;
BEGIN
  IF p_viewer_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid TSRG snapshot lookup' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users viewer
    WHERE viewer.id = p_viewer_id
      AND viewer.deleted_at IS NULL
      AND (viewer.banned_until IS NULL OR viewer.banned_until <= now())
      AND viewer.is_anonymous IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'TSRG snapshot viewer unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT snapshot.id
    INTO v_snapshot_id
  FROM public.tsrg_feed_snapshots snapshot
  WHERE snapshot.viewer_id = p_viewer_id
    AND snapshot.request_id = p_request_id;

  RETURN v_snapshot_id;
END;
$find_snapshot$;

REVOKE ALL ON FUNCTION public.find_tsrg_feed_snapshot_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_tsrg_feed_snapshot_v1(uuid, uuid)
  TO service_role;

COMMIT;
