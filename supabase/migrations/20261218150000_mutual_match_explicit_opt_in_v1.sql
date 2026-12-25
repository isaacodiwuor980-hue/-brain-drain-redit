-- Explicit, revocable consent for mutual matching and its derived signals.
--
-- is_discoverable controls public people search only and defaults true for
-- existing accounts. It is NOT consent to mutual matching, stylometry,
-- activity histograms or proximity matching. This separate flag defaults
-- false for every existing and new account.
--
-- Opt-out is atomic: clear the server-derived communication vector, activity
-- histogram and H3 cells so no stale signal remains available for matching.
-- User-entered offers/needs tags and completed handshakes are retained.
--
-- Source-only until the canonical migration chain, backup/restore and
-- two-account acceptance gates are complete.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match consent requires public.profiles';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'comm_vector'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'hourly_activity'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'h3_res8'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'h3_res6'
  ) THEN
    RAISE EXCEPTION 'Mutual-match consent requires the 20261218130000 signal columns';
  END IF;
END
$preflight$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS mutual_match_opt_in boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS profiles_mutual_match_opt_in_idx
  ON public.profiles (id)
  WHERE mutual_match_opt_in = true AND is_discoverable = true;

CREATE OR REPLACE FUNCTION public.set_mutual_match_opt_in_v1(
  p_uid uuid,
  p_enabled boolean
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'set_mutual_match_opt_in_v1 requires a user id and explicit boolean';
  END IF;

  UPDATE public.profiles
     SET mutual_match_opt_in = p_enabled,
         comm_vector = CASE WHEN p_enabled THEN comm_vector ELSE NULL END,
         hourly_activity = CASE
           WHEN p_enabled THEN hourly_activity
           ELSE array_fill(0, ARRAY[24])
         END,
         h3_res8 = CASE WHEN p_enabled THEN h3_res8 ELSE NULL END,
         h3_res6 = CASE WHEN p_enabled THEN h3_res6 ELSE NULL END
   WHERE id = p_uid;

  RETURN FOUND;
END;
$fn$;

COMMENT ON COLUMN public.profiles.mutual_match_opt_in IS
  'Explicit user consent for mutual matching. False by default. Distinct from is_discoverable, which only controls public people search. Opt-out clears server-derived communication, activity and H3 signals.';
COMMENT ON FUNCTION public.set_mutual_match_opt_in_v1(uuid, boolean) IS
  'Service-role-only consent transition. Opt-out atomically clears communication, activity and H3 matching signals; opt-in does not restore prior signals.';

REVOKE ALL ON FUNCTION public.set_mutual_match_opt_in_v1(uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_mutual_match_opt_in_v1(uuid, boolean)
  TO service_role;

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.profiles
     WHERE mutual_match_opt_in IS DISTINCT FROM false
  ) THEN
    RAISE EXCEPTION 'Existing profiles must default to mutual_match_opt_in=false';
  END IF;
END
$verify$;

COMMIT;
