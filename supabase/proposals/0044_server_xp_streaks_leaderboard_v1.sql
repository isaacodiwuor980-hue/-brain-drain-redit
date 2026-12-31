-- SUPERSEDED by migrations/20261227093000_xp_awarded_by_database_v1.sql. Do not apply.
-- PROPOSAL ONLY — do not apply.
--
-- Item M: Server-authoritative XP event ledger and SQL-computed rankings.
-- Point amounts are derived server-side from action_type and guarded by an
-- idempotency key so client payloads cannot inflate scores or double-award.

BEGIN;

CREATE TABLE IF NOT EXISTS public.xp_events_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action_type text NOT NULL CHECK (action_type IN ('daily_checkin', 'brain_deposit', 'circle_contribution', 'habit_completed')),
  xp_delta integer NOT NULL CHECK (xp_delta BETWEEN 1 AND 100),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS xp_events_window_user_idx
  ON public.xp_events_v1 (created_at DESC, user_id);

REVOKE ALL ON TABLE public.xp_events_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.xp_events_v1 ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.award_xp_event_v1(
  p_user_id uuid,
  p_action_type text,
  p_idempotency_key text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_delta integer;
BEGIN
  IF p_user_id IS NULL OR length(btrim(coalesce(p_idempotency_key, ''))) = 0 THEN
    RAISE EXCEPTION 'Invalid XP award parameters' USING ERRCODE = '22023';
  END IF;

  v_delta := CASE p_action_type
    WHEN 'daily_checkin' THEN 10
    WHEN 'brain_deposit' THEN 20
    WHEN 'circle_contribution' THEN 15
    WHEN 'habit_completed' THEN 5
    ELSE NULL
  END;
  IF v_delta IS NULL THEN
    RAISE EXCEPTION 'Unknown XP action type' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.xp_events_v1 (user_id, action_type, xp_delta, idempotency_key)
  VALUES (p_user_id, p_action_type, v_delta, btrim(p_idempotency_key))
  ON CONFLICT (user_id, idempotency_key) DO NOTHING;

  RETURN (
    SELECT coalesce(sum(xp_delta), 0)::integer
    FROM public.xp_events_v1
    WHERE user_id = p_user_id
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.list_xp_leaderboard_v1(
  p_window_days integer DEFAULT 30,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  user_id uuid,
  total_xp bigint,
  rank bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF p_window_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'Invalid leaderboard window' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    e.user_id,
    sum(e.xp_delta)::bigint AS total_xp,
    rank() OVER (ORDER BY sum(e.xp_delta) DESC) AS rank
  FROM public.xp_events_v1 AS e
  WHERE e.created_at >= now() - make_interval(days => p_window_days)
  GROUP BY e.user_id
  ORDER BY total_xp DESC, e.user_id ASC
  LIMIT LEAST(GREATEST(coalesce(p_limit, 20), 1), 50);
END;
$fn$;

REVOKE ALL ON FUNCTION public.award_xp_event_v1(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_xp_leaderboard_v1(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.award_xp_event_v1(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_xp_leaderboard_v1(integer, integer) TO service_role;

COMMIT;
