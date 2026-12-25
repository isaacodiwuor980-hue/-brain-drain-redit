-- Mutual-match signal columns: communication vector, chronotype histogram,
-- H3 proximity cells and trust score.
--
-- Additive only — every column is nullable/defaulted so existing rows are
-- untouched and every older API build keeps working (columns are simply not
-- selected until the matching routes read them).
--
-- Design notes:
--   * comm_vector      — 4-float stylometric EMA (see lib/mutual-match/
--                        communication.ts). NULL means "no text signal yet";
--                        consumers must treat NULL as neutral, never as 0.
--   * hourly_activity  — 24-bucket interaction histogram (client's local
--                        hour). Defaulted to 24 zeros so increments are a
--                        plain read-modify-write.
--   * h3_res8/h3_res6  — Uber H3 cells only. Raw coordinates are converted
--                        server-side in POST /api/matches/geo and are NEVER
--                        written to this table.
--   * trust_score      — 0.00–1.00 EigenTrust-style accumulator, default
--                        0.50 (neutral). Phase 3 adjusts it via confirmed
--                        handshakes.
--
-- Browser roles receive no column grant (the 0031 allowlist is untouched);
-- these signals are read and written only by the authenticated API server.
-- Per AGENTS.md §2 this migration is source-only until the owner's reviewed
-- migration window.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match signal columns require public.profiles';
  END IF;
  -- Hard dependency: the candidate RPC excludes bilateral blocks at SQL
  -- level. Fail the migration rather than ship a route that could surface
  -- a blocked profile (20261213170000 creates user_blocks).
  IF to_regclass('public.user_blocks') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match candidates require public.user_blocks (apply 20261213170000 first)';
  END IF;
END
$preflight$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS comm_vector real[],
  ADD COLUMN IF NOT EXISTS hourly_activity integer[]
    NOT NULL DEFAULT array_fill(0, ARRAY[24]),
  ADD COLUMN IF NOT EXISTS h3_res8 text,
  ADD COLUMN IF NOT EXISTS h3_res6 text,
  ADD COLUMN IF NOT EXISTS trust_score numeric(3,2) NOT NULL DEFAULT 0.50;

-- Shape guards. Existing rows satisfy every constraint via the defaults, so
-- no NOT VALID deferral is needed.
DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.profiles
     WHERE comm_vector IS NOT NULL
       AND array_length(comm_vector, 1) <> 4
  ) THEN
    RAISE EXCEPTION 'profiles.comm_vector must contain exactly 4 floats when set';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.profiles
     WHERE array_length(hourly_activity, 1) IS DISTINCT FROM 24
  ) THEN
    RAISE EXCEPTION 'profiles.hourly_activity must contain exactly 24 buckets';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.profiles
     WHERE trust_score < 0 OR trust_score > 1
  ) THEN
    RAISE EXCEPTION 'profiles.trust_score must be between 0.00 and 1.00';
  END IF;
END
$verify$;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS comm_vector_shape_check,
  ADD CONSTRAINT comm_vector_shape_check
    CHECK (comm_vector IS NULL OR array_length(comm_vector, 1) = 4);

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS hourly_activity_shape_check,
  ADD CONSTRAINT hourly_activity_shape_check
    CHECK (array_length(hourly_activity, 1) = 24);

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS trust_score_range_check,
  ADD CONSTRAINT trust_score_range_check
    CHECK (trust_score >= 0 AND trust_score <= 1);

-- Proximity candidate lookup: the daily route expands the caller's res-8 cell
-- into its 7-cell ring and probes this index.
CREATE INDEX IF NOT EXISTS profiles_h3_res8_idx
  ON public.profiles (h3_res8)
  WHERE h3_res8 IS NOT NULL;
CREATE INDEX IF NOT EXISTS profiles_h3_res6_idx
  ON public.profiles (h3_res6)
  WHERE h3_res6 IS NOT NULL;

-- Seed the release flag default-off, mirroring the 20261213123459 convention.
-- Preserved on conflict so a later migration can never silently flip it.
DO $flags$
BEGIN
  IF to_regclass('public.server_feature_flags') IS NOT NULL THEN
    INSERT INTO public.server_feature_flags (name, enabled)
    VALUES ('mutual_match_v1', false)
    ON CONFLICT (name) DO NOTHING;
  END IF;
END
$flags$;

COMMENT ON COLUMN public.profiles.comm_vector IS
  'Stylometric communication EMA of 4 floats in [0,1] (sentence length, question ratio, expressiveness, lexical diversity). NULL = no text signal; consumers treat NULL as neutral.';
COMMENT ON COLUMN public.profiles.hourly_activity IS
  '24-bucket interaction histogram indexed by the account local hour, incremented by the authenticated activity endpoint.';
COMMENT ON COLUMN public.profiles.h3_res8 IS
  'Uber H3 resolution-8 cell (~0.7km2) derived server-side from a one-time geolocation opt-in. Raw coordinates are never stored.';
COMMENT ON COLUMN public.profiles.h3_res6 IS
  'Uber H3 resolution-6 cell (~36km2) derived server-side from a one-time geolocation opt-in. Raw coordinates are never stored.';
COMMENT ON COLUMN public.profiles.trust_score IS
  'Neutral-default trust accumulator in [0,1]; adjusted only by server-computed signals such as confirmed mutual-help handshakes.';

-- Atomic chronotype increment. A read-modify-write in the API would drop
-- concurrent interactions; this single UPDATE bumps exactly one bucket under
-- the row lock. SQL arrays are 1-based, so hour h lives at index h + 1
-- (array_replace() matches by VALUE, so subscript assignment is required).
-- Returns true when a bucket was bumped, false when the profile row is
-- missing (the route translates that into PROFILE_REQUIRED).
CREATE OR REPLACE FUNCTION public.bump_hourly_activity(p_uid uuid, p_hour smallint)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL OR p_hour IS NULL OR p_hour < 0 OR p_hour > 23 THEN
    RAISE EXCEPTION 'bump_hourly_activity requires a user id and an hour in 0..23';
  END IF;
  UPDATE public.profiles
     SET hourly_activity[p_hour + 1] =
           LEAST(COALESCE(hourly_activity[p_hour + 1], 0) + 1, 10000)
   WHERE id = p_uid
     AND cardinality(hourly_activity) = 24;
  RETURN FOUND;
END;
$fn$;

-- Service-role only: browser roles must not bump their own (or anyone's)
-- histogram directly; the authenticated API is the sole writer.
REVOKE ALL ON FUNCTION public.bump_hourly_activity(uuid, smallint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_hourly_activity(uuid, smallint)
  TO service_role;

COMMENT ON FUNCTION public.bump_hourly_activity(uuid, smallint) IS
  'Atomically increments one hourly_activity bucket (hour 0..23, 1-based SQL index hour+1) for the given profile. Returns false when no profile row exists. Service-role only.';

-- Indexed candidate prefilter for the daily-matches route. This function does
-- NOT score: it returns a deterministic pool of discoverable, unblocked
-- account ids that either (a) overlap the caller's offers/needs in either
-- direction, (b) sit inside the caller's res-6/res-8 H3 ring, or (c) cover
-- the caller who carries no signals at all (every discoverable account, so
-- the API can still rank on personality/style/chronotype/trust). Scoring
-- stays in TypeScript (lib/mutual-match/score.ts) per the compute decision.
--
-- Block exclusion is bilateral and enforced here, not in the route: neither
-- direction of user_blocks may surface a candidate.
CREATE OR REPLACE FUNCTION public.mutual_match_candidates_v1(
  p_uid uuid,
  p_ring6 text[],
  p_ring8 text[],
  p_limit integer
) RETURNS SETOF uuid
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
DECLARE
  v_offers text[];
  v_needs text[];
  v_has_tag_signal boolean;
  v_has_geo_signal boolean;
  v_limit integer;
BEGIN
  IF p_uid IS NULL THEN
    RAISE EXCEPTION 'mutual_match_candidates_v1 requires a user id';
  END IF;
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);

  SELECT c.offers_tags, c.needs_tags
    INTO v_offers, v_needs
    FROM public.profiles c
   WHERE c.id = p_uid;

  v_has_tag_signal := COALESCE(cardinality(v_offers), 0) > 0
                   OR COALESCE(cardinality(v_needs), 0) > 0;
  v_has_geo_signal := COALESCE(cardinality(p_ring6), 0) > 0
                   OR COALESCE(cardinality(p_ring8), 0) > 0;

  RETURN QUERY
  SELECT cand.id
    FROM public.profiles cand
   WHERE cand.is_discoverable
     AND cand.id <> p_uid
     AND (
       -- Caller carries no signals at all: rank the whole discoverable set.
       (NOT v_has_tag_signal AND NOT v_has_geo_signal)
       -- Their offers satisfy my needs, or their needs match my offers.
       OR (COALESCE(cardinality(v_needs), 0) > 0
           AND cand.offers_tags && v_needs)
       OR (COALESCE(cardinality(v_offers), 0) > 0
           AND cand.needs_tags && v_offers)
       -- Proximity ring membership (partial H3 indexes).
       OR (COALESCE(cardinality(p_ring6), 0) > 0
           AND cand.h3_res6 = ANY(p_ring6))
       OR (COALESCE(cardinality(p_ring8), 0) > 0
           AND cand.h3_res8 = ANY(p_ring8))
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = p_uid AND b.blocked_id = cand.id)
           OR (b.blocker_id = cand.id AND b.blocked_id = p_uid)
     )
   ORDER BY cand.created_at DESC, cand.id ASC
   LIMIT v_limit;
END;
$fn$;

-- Service-role only: browser roles must never enumerate the candidate pool
-- (it leaks offers/needs and H3 membership of other accounts).
REVOKE ALL ON FUNCTION public.mutual_match_candidates_v1(uuid, text[], text[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_match_candidates_v1(uuid, text[], text[], integer)
  TO service_role;

COMMENT ON FUNCTION public.mutual_match_candidates_v1(uuid, text[], text[], integer) IS
  'Deterministic unblocked discoverable candidate pool for daily matches: offer/need overlap either direction, res-6/res-8 ring membership, or the full discoverable set when the caller has no signals. Order: created_at DESC, id ASC. Limit clamped 1..500. Service-role only.';

COMMIT;
