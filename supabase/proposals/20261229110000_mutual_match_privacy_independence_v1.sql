-- Mutual matching is governed by its own explicit opt-in, not the
-- separate public people-search discoverability preference.
--
-- A person who hides their profile from public people search may still
-- participate in mutual matching when they explicitly enable that feature.
-- Both sides must opt in; bilateral blocks and the rolling trust budget
-- remain enforced by the service-only RPCs.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('public.user_blocks') IS NULL
     OR to_regclass('public.mutual_handshakes') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match privacy independence requires profiles, user_blocks and mutual_handshakes';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.mutual_match_candidates_v2(
  p_uid uuid,
  p_offer_variants text[],
  p_need_variants text[],
  p_ring6 text[],
  p_ring8 text[],
  p_limit integer
)
RETURNS SETOF uuid
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL THEN
    RAISE EXCEPTION 'mutual_match_candidates_v2 requires a user id';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_uid AND mutual_match_opt_in = true
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT cand.id
    FROM public.profiles cand
    CROSS JOIN LATERAL (
      SELECT COALESCE(cand.offers_tags && p_need_variants, false) AS gives_me,
             COALESCE(cand.needs_tags && p_offer_variants, false) AS takes_from_me
    ) fit
   WHERE cand.mutual_match_opt_in = true
     AND cand.id <> p_uid
     AND (
       (COALESCE(cardinality(p_offer_variants), 0) = 0 AND COALESCE(cardinality(p_need_variants), 0) = 0
        AND COALESCE(cardinality(p_ring6), 0) = 0 AND COALESCE(cardinality(p_ring8), 0) = 0)
       OR fit.gives_me OR fit.takes_from_me
       OR COALESCE(cand.h3_res8 = ANY(p_ring8), false) OR COALESCE(cand.h3_res6 = ANY(p_ring6), false)
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id = p_uid AND b.blocked_id = cand.id)
           OR (b.blocker_id = cand.id AND b.blocked_id = p_uid)
     )
   ORDER BY
     (fit.gives_me AND fit.takes_from_me) DESC,
     (fit.gives_me OR fit.takes_from_me) DESC,
     (COALESCE(cand.h3_res8 = ANY(p_ring8), false) OR COALESCE(cand.h3_res6 = ANY(p_ring6), false)) DESC,
     cand.created_at DESC, cand.id ASC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
END;
$fn$;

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

  IF EXISTS (
    SELECT 1 FROM public.user_blocks AS b
     WHERE (b.blocker_id = p_caller AND b.blocked_id = p_other)
        OR (b.blocker_id = p_other AND b.blocked_id = p_caller)
  ) THEN
    RETURN 'blocked';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_caller AND mutual_match_opt_in = true
  ) OR NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_other AND mutual_match_opt_in = true
  ) THEN
    RETURN 'not_available';
  END IF;

  v_low := LEAST(p_caller, p_other);
  v_high := GREATEST(p_caller, p_other);

  FOR v_attempt IN 1..2 LOOP
    UPDATE public.mutual_handshakes
       SET status = 'confirmed',
           confirmed_at = now()
     WHERE user_low_id = v_low
       AND user_high_id = v_high
       AND status = 'pending'
       AND initiated_by <> p_caller;
    IF FOUND THEN
      PERFORM 1 FROM public.profiles WHERE id = v_low FOR UPDATE;
      PERFORM 1 FROM public.profiles WHERE id = v_high FOR UPDATE;

      IF (SELECT count(*) FROM public.profiles
           WHERE id IN (p_caller, p_other) AND created_at <= now() - interval '30 days') = 2 THEN
        UPDATE public.profiles AS target
           SET trust_score = LEAST(target.trust_score + 0.05, 1.0)
         WHERE target.id IN (p_caller, p_other)
           AND (SELECT count(*) FROM public.mutual_handshakes m
                 WHERE (m.user_low_id = target.id OR m.user_high_id = target.id)
                   AND m.status = 'confirmed'
                   AND m.confirmed_at > now() - interval '7 days') <= 2;
      END IF;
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
      CONTINUE;
    END IF;

    IF v_status = 'confirmed' THEN
      RETURN 'already_confirmed';
    END IF;
    RETURN 'already_pending';
  END LOOP;

  RETURN 'already_pending';
END;
$fn$;

REVOKE ALL ON FUNCTION public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  TO service_role;

COMMENT ON FUNCTION public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer) IS
  'Returns explicitly opted-in mutual-match candidates ranked by reciprocal offer/need fit, then coarse H3 proximity. Independent of public people-search discoverability. Server-only.';
COMMENT ON FUNCTION public.mutual_handshake_v1(uuid, uuid) IS
  'Service-only bilateral mutual-help handshake. Both accounts require explicit mutual-match opt-in; public people-search discoverability is independent. Trust increases by 0.05 only on pending-to-confirmed, only for accounts at least 30 days old, at most twice per account in a rolling seven-day window, with per-account row locks serializing concurrent confirmations.';

COMMIT;
