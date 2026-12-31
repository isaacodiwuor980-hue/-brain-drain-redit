-- SUPERSEDED by migrations/20261227093000_xp_awarded_by_database_v1.sql. Do not apply.
-- PROPOSAL ONLY — do not apply.
--
-- Server-authoritative XP and leaderboard.
--
-- Why this exists: the client used to persist a hard-coded leaderboard of
-- invented people with invented scores. That was deleted rather than papered
-- over. This proposal is the real thing it was standing in for: an append-only
-- ledger, amounts owned by the server, and a ranking computed by the database.
--
-- Rules encoded here:
--   * the client never sends an amount — only an action name and an idempotency
--     key. The amount comes from xp_action_values_v1.
--   * the same idempotency key can never award twice (unique index + replay
--     response), so a retried or replayed request is harmless.
--   * ranking is a query over the ledger, so there is no separate counter to
--     drift and no client-visible score to tamper with.
--
-- Acceptance tests:
--   api-server/src/routes/xp.http.test.ts
--   api-server/src/routes/xp.migration.test.ts

BEGIN;

CREATE TABLE IF NOT EXISTS public.xp_action_values_v1 (
  action text PRIMARY KEY CHECK (action ~ '^[a-z][a-z0-9_]{0,63}$'),
  amount integer NOT NULL CHECK (amount > 0 AND amount <= 10000),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.xp_action_values_v1(action, amount) VALUES
  ('post_created', 10),
  ('answer_given', 15),
  ('circle_checkin', 5),
  ('practice_scenario_completed', 20),
  ('brain_created', 25)
ON CONFLICT (action) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.xp_ledger_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action text NOT NULL REFERENCES public.xp_action_values_v1(action),
  amount integer NOT NULL CHECK (amount > 0),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT xp_ledger_v1_owner_key_unique UNIQUE (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_xp_ledger_v1_owner_created
  ON public.xp_ledger_v1 (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_xp_ledger_v1_created
  ON public.xp_ledger_v1 (created_at DESC);

ALTER TABLE public.xp_ledger_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.xp_action_values_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.xp_ledger_v1, public.xp_action_values_v1
  FROM PUBLIC, anon, authenticated, service_role;

-- ── Award ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.award_xp_v1(
  p_owner uuid,
  p_action text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $award$
DECLARE
  v_amount integer;
  v_existing public.xp_ledger_v1%ROWTYPE;
  v_inserted public.xp_ledger_v1%ROWTYPE;
  v_total bigint;
BEGIN
  IF p_owner IS NULL
     OR p_action IS NULL OR p_action !~ '^[a-z][a-z0-9_]{0,63}$'
     OR p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'invalid xp award' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS auth_user
    WHERE auth_user.id = p_owner
      AND auth_user.deleted_at IS NULL
      AND (auth_user.banned_until IS NULL OR auth_user.banned_until <= now())
  ) THEN
    RAISE EXCEPTION 'owner is not an active Auth user' USING ERRCODE = '42501';
  END IF;

  SELECT value.amount INTO v_amount
  FROM public.xp_action_values_v1 AS value
  WHERE value.action = p_action;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown xp action' USING ERRCODE = '22023';
  END IF;

  SELECT award.* INTO v_existing
  FROM public.xp_ledger_v1 AS award
  WHERE award.owner_id = p_owner AND award.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT coalesce(sum(entry.amount), 0) INTO v_total
    FROM public.xp_ledger_v1 AS entry WHERE entry.owner_id = p_owner;

    RETURN jsonb_build_object(
      'owner_id', p_owner,
      'action', v_existing.action,
      'amount', v_existing.amount,
      'awarded_at', v_existing.created_at,
      'total', v_total,
      'replayed', true
    );
  END IF;

  INSERT INTO public.xp_ledger_v1(owner_id, action, amount, idempotency_key)
  VALUES (p_owner, p_action, v_amount, p_idempotency_key)
  RETURNING * INTO v_inserted;

  SELECT coalesce(sum(entry.amount), 0) INTO v_total
  FROM public.xp_ledger_v1 AS entry WHERE entry.owner_id = p_owner;

  RETURN jsonb_build_object(
    'owner_id', v_inserted.owner_id,
    'action', v_inserted.action,
    'amount', v_inserted.amount,
    'awarded_at', v_inserted.created_at,
    'total', v_total,
    'replayed', false
  );
END;
$award$;

-- ── Ranking ─────────────────────────────────────────────────────────────────
-- Ties break on who reached the score first, then on the stable owner id, so the
-- order never flickers between requests.
CREATE OR REPLACE FUNCTION public.leaderboard_v1(
  p_window text DEFAULT 'weekly',
  p_limit integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $board$
DECLARE
  v_since timestamptz;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_rows jsonb;
BEGIN
  IF p_window IS NULL OR p_window NOT IN ('daily', 'weekly', 'all_time') THEN
    RAISE EXCEPTION 'invalid leaderboard window' USING ERRCODE = '22023';
  END IF;

  v_since := CASE p_window
    WHEN 'daily' THEN date_trunc('day', now())
    WHEN 'weekly' THEN date_trunc('week', now())
    ELSE 'epoch'::timestamptz
  END;

  WITH scored AS (
    SELECT entry.owner_id,
           sum(entry.amount)::integer AS score,
           min(entry.created_at) AS first_award_at
    FROM public.xp_ledger_v1 AS entry
    WHERE entry.created_at >= v_since
    GROUP BY entry.owner_id
  ), ranked AS (
    SELECT scored.owner_id,
           scored.score,
           scored.first_award_at,
           row_number() OVER (
             ORDER BY scored.score DESC, scored.first_award_at ASC, scored.owner_id ASC
           )::integer AS rank
    FROM scored
  )
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'owner_id', ranked.owner_id,
               'score', ranked.score,
               'rank', ranked.rank,
               'first_award_at', ranked.first_award_at
             ) ORDER BY ranked.rank
           ),
           '[]'::jsonb
         )
    INTO v_rows
  FROM ranked
  WHERE ranked.rank <= v_limit;

  RETURN jsonb_build_object('window', p_window, 'since', v_since, 'entries', v_rows);
END;
$board$;

REVOKE ALL ON FUNCTION public.award_xp_v1(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.leaderboard_v1(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
