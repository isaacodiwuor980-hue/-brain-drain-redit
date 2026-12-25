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
  ) OR to_regclass('public.mutual_handshakes') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match consent requires the 20261218130000 signal columns';
  END IF;
END
$preflight$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS mutual_match_opt_in boolean NOT NULL DEFAULT false;

-- Also normalize a partially-created column from an earlier interrupted
-- rollout without resetting existing explicit user preferences.
UPDATE public.profiles SET mutual_match_opt_in = false WHERE mutual_match_opt_in IS NULL;
ALTER TABLE public.profiles
  ALTER COLUMN mutual_match_opt_in SET DEFAULT false,
  ALTER COLUMN mutual_match_opt_in SET NOT NULL;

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
DECLARE
  v_updated boolean;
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
  v_updated := FOUND;

  IF NOT p_enabled THEN
    DELETE FROM public.mutual_handshakes
     WHERE status = 'pending'
       AND (user_low_id = p_uid OR user_high_id = p_uid);
  END IF;

  RETURN COALESCE(v_updated, false);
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

-- ADD COLUMN's false default is verified by the migration contract test.



-- Reassert every write/read boundary after adding explicit consent.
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
     AND mutual_match_opt_in = true
     AND cardinality(hourly_activity) = 24;
  RETURN FOUND;
END;
$fn$;

-- Service-role only: browser roles must not bump their own (or anyone's)
-- histogram directly; the authenticated API is the sole writer.

REVOKE ALL ON FUNCTION public.bump_hourly_activity(uuid, smallint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_hourly_activity(uuid, smallint) TO service_role;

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
   WHERE c.id = p_uid
     AND c.mutual_match_opt_in = true;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_has_tag_signal := COALESCE(cardinality(v_offers), 0) > 0
                   OR COALESCE(cardinality(v_needs), 0) > 0;
  v_has_geo_signal := COALESCE(cardinality(p_ring6), 0) > 0
                   OR COALESCE(cardinality(p_ring8), 0) > 0;

  RETURN QUERY
  SELECT cand.id
    FROM public.profiles cand
   WHERE cand.is_discoverable
     AND cand.mutual_match_opt_in = true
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
GRANT EXECUTE ON FUNCTION public.mutual_match_candidates_v1(uuid, text[], text[], integer) TO service_role;

CREATE OR REPLACE FUNCTION public.mutual_handshake_v1(p_caller uuid, p_other uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
DECLARE
  v_low uuid;
  v_high uuid;
  v_initiator uuid;
  v_status text;
  v_attempt integer;
BEGIN
  IF p_caller IS NULL OR p_other IS NULL OR p_caller = p_other THEN
    RAISE EXCEPTION 'mutual_handshake_v1 requires two distinct user ids';
  END IF;

  -- Bilateral blocks refuse handshakes before anything is written (fail
  -- closed, mirroring the block predicates in mutual_match_candidates_v1).
  IF EXISTS (
    SELECT 1 FROM public.user_blocks AS b
     WHERE (b.blocker_id = p_caller AND b.blocked_id = p_other)
        OR (b.blocker_id = p_other AND b.blocked_id = p_caller)
  ) THEN
    RETURN 'blocked';
  END IF;

  -- Matching requires current, bilateral consent and discoverability. Do
  -- not reveal which side opted out; return the same unavailable result.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_caller AND mutual_match_opt_in = true AND is_discoverable = true
  ) OR NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_other AND mutual_match_opt_in = true AND is_discoverable = true
  ) THEN
    RETURN 'not_available';
  END IF;

  v_low := LEAST(p_caller, p_other);
  v_high := GREATEST(p_caller, p_other);

  -- Two passes: one for the settled path, one for the race where both sides
  -- click at once and the counterparty's row lands between our confirm
  -- attempt and our insert.
  FOR v_attempt IN 1..2 LOOP
    -- Confirm path: the other side already initiated; this UPDATE (and its
    -- row lock) is the only place trust moves, and only pending -> confirmed.
    UPDATE public.mutual_handshakes
       SET status = 'confirmed',
           confirmed_at = now()
     WHERE user_low_id = v_low
       AND user_high_id = v_high
       AND status = 'pending'
       AND initiated_by <> p_caller;
    IF FOUND THEN
      UPDATE public.profiles
         SET trust_score = LEAST(trust_score + 0.05, 1.0)
       WHERE id IN (p_caller, p_other);
      RETURN 'confirmed';
    END IF;

    SELECT initiated_by, status
      INTO v_initiator, v_status
      FROM public.mutual_handshakes
     WHERE user_low_id = v_low
       AND user_high_id = v_high;
    IF NOT FOUND THEN
      INSERT INTO public.mutual_handshakes
        (user_low_id, user_high_id, initiated_by, status)
      VALUES (v_low, v_high, p_caller, 'pending')
      ON CONFLICT (user_low_id, user_high_id) DO NOTHING;
      IF FOUND THEN
        RETURN 'initiated';
      END IF;
      CONTINUE; -- row appeared concurrently — loop to re-read and settle
    END IF;

    IF v_status = 'confirmed' THEN
      RETURN 'already_confirmed';
    END IF;
    RETURN 'already_pending'; -- pending row whose initiator is p_caller
  END LOOP;

  RETURN 'already_pending';
END;
$fn$;


REVOKE ALL ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_handshake_v1(uuid, uuid) TO service_role;

 
-- Atomically update approximate H3 cells only while consent remains enabled.
-- The API's earlier read is for user-facing error handling; this RPC is the
-- authorization boundary that closes the read-then-write opt-out race.
CREATE OR REPLACE FUNCTION public.set_mutual_match_h3_cells_v1(
  p_uid uuid,
  p_h3_res8 text,
  p_h3_res6 text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL OR p_h3_res8 IS NULL OR p_h3_res6 IS NULL
     OR p_h3_res8 !~ '^[0-9a-f]{15}
-- still enabled. This closes the read-then-write race where an in-flight
-- post/comment could otherwise repopulate signals after an opt-out.
CREATE OR REPLACE FUNCTION public.record_mutual_match_comm_vector_v1(
  p_uid uuid,
  p_sample real[],
  p_alpha double precision DEFAULT 0.2
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL OR p_sample IS NULL OR cardinality(p_sample) <> 4
     OR p_alpha IS NULL OR p_alpha < 0 OR p_alpha > 1
     OR EXISTS (SELECT 1 FROM unnest(p_sample) AS sample(value) WHERE sample.value < 0 OR sample.value > 1) THEN
    RAISE EXCEPTION 'record_mutual_match_comm_vector_v1 requires a user id, four normalized values and alpha in 0..1';
  END IF;

  UPDATE public.profiles
     SET comm_vector = CASE
       WHEN cardinality(comm_vector) = 4 THEN ARRAY[
         COALESCE(comm_vector[1], p_sample[1]) * (1 - p_alpha) + p_sample[1] * p_alpha,
         COALESCE(comm_vector[2], p_sample[2]) * (1 - p_alpha) + p_sample[2] * p_alpha,
         COALESCE(comm_vector[3], p_sample[3]) * (1 - p_alpha) + p_sample[3] * p_alpha,
         COALESCE(comm_vector[4], p_sample[4]) * (1 - p_alpha) + p_sample[4] * p_alpha
       ]::real[]
       ELSE p_sample
     END
   WHERE id = p_uid
     AND mutual_match_opt_in = true;

  RETURN FOUND;
END;
$fn$;

COMMENT ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision) IS
  'Atomically applies the communication-vector EMA only while mutual-match consent remains enabled; prevents in-flight writes from restoring derived signals after opt-out.';

REVOKE ALL ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  TO service_role;

COMMIT;

     OR p_h3_res6 !~ '^[0-9a-f]{15}
-- still enabled. This closes the read-then-write race where an in-flight
-- post/comment could otherwise repopulate signals after an opt-out.
CREATE OR REPLACE FUNCTION public.record_mutual_match_comm_vector_v1(
  p_uid uuid,
  p_sample real[],
  p_alpha double precision DEFAULT 0.2
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL OR p_sample IS NULL OR cardinality(p_sample) <> 4
     OR p_alpha IS NULL OR p_alpha < 0 OR p_alpha > 1
     OR EXISTS (SELECT 1 FROM unnest(p_sample) AS value WHERE value < 0 OR value > 1) THEN
    RAISE EXCEPTION 'record_mutual_match_comm_vector_v1 requires a user id, four normalized values and alpha in 0..1';
  END IF;

  UPDATE public.profiles
     SET comm_vector = CASE
       WHEN cardinality(comm_vector) = 4 THEN ARRAY[
         COALESCE(comm_vector[1], p_sample[1]) * (1 - p_alpha) + p_sample[1] * p_alpha,
         COALESCE(comm_vector[2], p_sample[2]) * (1 - p_alpha) + p_sample[2] * p_alpha,
         COALESCE(comm_vector[3], p_sample[3]) * (1 - p_alpha) + p_sample[3] * p_alpha,
         COALESCE(comm_vector[4], p_sample[4]) * (1 - p_alpha) + p_sample[4] * p_alpha
       ]::real[]
       ELSE p_sample
     END
   WHERE id = p_uid
     AND mutual_match_opt_in = true;

  RETURN FOUND;
END;
$fn$;

COMMENT ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision) IS
  'Atomically applies the communication-vector EMA only while mutual-match consent remains enabled; prevents in-flight writes from restoring derived signals after opt-out.';

REVOKE ALL ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  TO service_role;

COMMIT;
 THEN
    RAISE EXCEPTION 'set_mutual_match_h3_cells_v1 requires a user id and valid H3 cells';
  END IF;

  UPDATE public.profiles
     SET h3_res8 = p_h3_res8,
         h3_res6 = p_h3_res6
   WHERE id = p_uid
     AND mutual_match_opt_in = true;
  IF FOUND THEN
    RETURN 'updated';
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = p_uid) THEN
    RETURN 'consent_required';
  END IF;
  RETURN 'profile_missing';
END;
$fn$;

COMMENT ON FUNCTION public.set_mutual_match_h3_cells_v1(uuid, text, text) IS
  'Writes only approximate H3 cells and only while mutual-match consent remains enabled; closes the opt-out race for location signals.';

REVOKE ALL ON FUNCTION public.set_mutual_match_h3_cells_v1(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_mutual_match_h3_cells_v1(uuid, text, text)
  TO service_role;

-- Atomically blend a derived communication sample only while consent is
-- still enabled. This closes the read-then-write race where an in-flight
-- post/comment could otherwise repopulate signals after an opt-out.
CREATE OR REPLACE FUNCTION public.record_mutual_match_comm_vector_v1(
  p_uid uuid,
  p_sample real[],
  p_alpha double precision DEFAULT 0.2
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL OR p_sample IS NULL OR cardinality(p_sample) <> 4
     OR p_alpha IS NULL OR p_alpha < 0 OR p_alpha > 1
     OR EXISTS (SELECT 1 FROM unnest(p_sample) AS value WHERE value < 0 OR value > 1) THEN
    RAISE EXCEPTION 'record_mutual_match_comm_vector_v1 requires a user id, four normalized values and alpha in 0..1';
  END IF;

  UPDATE public.profiles
     SET comm_vector = CASE
       WHEN cardinality(comm_vector) = 4 THEN ARRAY[
         COALESCE(comm_vector[1], p_sample[1]) * (1 - p_alpha) + p_sample[1] * p_alpha,
         COALESCE(comm_vector[2], p_sample[2]) * (1 - p_alpha) + p_sample[2] * p_alpha,
         COALESCE(comm_vector[3], p_sample[3]) * (1 - p_alpha) + p_sample[3] * p_alpha,
         COALESCE(comm_vector[4], p_sample[4]) * (1 - p_alpha) + p_sample[4] * p_alpha
       ]::real[]
       ELSE p_sample
     END
   WHERE id = p_uid
     AND mutual_match_opt_in = true;

  RETURN FOUND;
END;
$fn$;

COMMENT ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision) IS
  'Atomically applies the communication-vector EMA only while mutual-match consent remains enabled; prevents in-flight writes from restoring derived signals after opt-out.';

REVOKE ALL ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  TO service_role;

COMMIT;
