-- Concurrency-safe rolling trust budget for mutual handshakes.
--
-- The prior trust-limit function counted confirmed handshakes while updating
-- profiles, but different pair rows can be confirmed concurrently. Lock both
-- profile rows in canonical UUID order before counting, so confirmations that
-- share an account serialize and cannot all observe the same stale count.
-- This proposal is source-only until the owner-approved migration window.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.mutual_handshakes') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Mutual-handshake concurrency guard requires mutual_handshakes and profiles';
  END IF;
END
$preflight$;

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
     WHERE id = p_caller AND mutual_match_opt_in = true AND is_discoverable = true
  ) OR NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_other AND mutual_match_opt_in = true AND is_discoverable = true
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
      -- Serialize trust-budget evaluation per account. Locking the pair in
      -- canonical order avoids deadlocks when several different handshakes
      -- involving the same users confirm at the same time.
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

REVOKE ALL ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  TO service_role;

COMMENT ON FUNCTION public.mutual_handshake_v1(uuid, uuid) IS
  'Service-only bilateral mutual-help handshake. Trust increases by 0.05 only on pending-to-confirmed, only for accounts at least 30 days old, at most twice per account in a rolling seven-day window, with per-account row locks serializing concurrent confirmations.';

COMMIT;
