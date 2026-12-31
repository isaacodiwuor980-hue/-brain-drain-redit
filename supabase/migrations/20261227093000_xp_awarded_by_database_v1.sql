-- Source only: apply during a reviewed migration window.
-- XP is written by the database when the action is saved. No caller can claim it.
-- Replaces proposals 0033 and 0044.

BEGIN;

CREATE TABLE IF NOT EXISTS public.xp_action_values_v1 (
  action text PRIMARY KEY CHECK (action ~ '^[a-z][a-z0-9_]{0,63}$'),
  amount integer NOT NULL CHECK (amount > 0 AND amount <= 10000),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.xp_action_values_v1(action, amount) VALUES
  ('post_created', 10),
  ('answer_given', 15),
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

CREATE OR REPLACE FUNCTION public.xp_award_saved_action_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_owner uuid;
  v_action text;
BEGIN
  IF TG_TABLE_NAME = 'brains' THEN
    v_owner := NEW.author_id;
    v_action := 'brain_created';
  ELSE
    v_owner := NEW.user_id;
    v_action := CASE WHEN NEW.post_type = 'answer' THEN 'answer_given' ELSE 'post_created' END;
  END IF;

  IF v_owner IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner::text, 8));
  -- At most five awards of one kind a day, so volume alone does not win.
  IF (SELECT count(*) FROM public.xp_ledger_v1 l
       WHERE l.owner_id = v_owner AND l.action = v_action AND l.created_at > now() - interval '1 day') >= 5 THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.xp_ledger_v1 (owner_id, action, amount, idempotency_key)
  SELECT v_owner, v.action, v.amount, TG_TABLE_NAME || ':' || NEW.id
    FROM public.xp_action_values_v1 v WHERE v.action = v_action
  ON CONFLICT (owner_id, idempotency_key) DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Points must never stop someone saving their work.
  RAISE WARNING 'xp award skipped: %', SQLSTATE;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.xp_award_saved_action_v1() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS posts_award_xp_v1 ON public.posts;
CREATE TRIGGER posts_award_xp_v1 AFTER INSERT ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.xp_award_saved_action_v1();
DROP TRIGGER IF EXISTS brains_award_xp_v1 ON public.brains;
CREATE TRIGGER brains_award_xp_v1 AFTER INSERT ON public.brains
  FOR EACH ROW EXECUTE FUNCTION public.xp_award_saved_action_v1();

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

REVOKE ALL ON FUNCTION public.leaderboard_v1(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.leaderboard_v1(text, integer) TO service_role;

COMMIT;
