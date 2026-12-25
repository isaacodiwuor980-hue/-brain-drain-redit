-- Mutual-match handshakes: the bilateral "Confirm Mutual Help" records.
--
-- One row per unordered account pair (user_low_id < user_high_id). One
-- side's click creates a `pending` row; the other side's click is the only
-- transition to `confirmed`, and exactly that transition moves both rows in
-- `profiles.trust_score` by a fixed +0.05, capped at 1.0. The row lock plus
-- the pending-only UPDATE predicate make the bump exactly-once per pair, no
-- matter how the two clicks interleave. Initiating never moves trust.
--
-- Additive source-only migration (AGENTS.md §2): unapplied until the
-- owner's reviewed migration window. Browser roles get no privileges and
-- RLS is enabled with zero policies, so even a stray grant cannot surface
-- handshake rows to anon/authenticated clients — the API-server service role
-- is the only writer (the daily route additionally sends Cache-Control:
-- no-store so handshake state never lands in an intermediate cache).

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match handshakes require public.profiles';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'trust_score'
  ) THEN
    RAISE EXCEPTION 'Mutual-match handshakes require profiles.trust_score — apply 20261218130000 first';
  END IF;
  IF to_regclass('public.user_blocks') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match handshakes require public.user_blocks — apply 20261213170000 first';
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS public.mutual_handshakes (
  user_low_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  user_high_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  initiated_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  CONSTRAINT mutual_handshakes_pkey
    PRIMARY KEY (user_low_id, user_high_id),
  CONSTRAINT mutual_handshakes_pair_order_check
    CHECK (user_low_id < user_high_id),
  CONSTRAINT mutual_handshakes_initiator_check
    CHECK (initiated_by = user_low_id OR initiated_by = user_high_id),
  CONSTRAINT mutual_handshakes_status_check
    CHECK (status IN ('pending', 'confirmed')),
  CONSTRAINT mutual_handshakes_confirmed_at_check
    CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS mutual_handshakes_user_high_id_idx
  ON public.mutual_handshakes (user_high_id);

ALTER TABLE public.mutual_handshakes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mutual_handshakes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mutual_handshakes
  TO service_role;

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

COMMENT ON TABLE public.mutual_handshakes IS
  'Bilateral confirm-requests between matched accounts: one row per unordered pair, pending until the other side confirms; trust_score moves +0.05 each side (cap 1.0) exactly once on the confirming transition.';
COMMENT ON COLUMN public.mutual_handshakes.initiated_by IS
  'Account whose first Confirm Mutual Help click created this row; always one of the two pair members.';

REVOKE ALL ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_handshake_v1(uuid, uuid)
  TO service_role;

COMMIT;
