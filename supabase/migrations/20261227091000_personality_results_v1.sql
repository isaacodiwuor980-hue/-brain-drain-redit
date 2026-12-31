-- Source only: apply during a reviewed migration window.
-- The personality test table, which the main database never received.

BEGIN;

CREATE TABLE IF NOT EXISTS public.personality_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  responses jsonb NOT NULL,
  extraversion numeric(3,2) NOT NULL,
  agreeableness numeric(3,2) NOT NULL,
  conscientiousness numeric(3,2) NOT NULL,
  neuroticism numeric(3,2) NOT NULL,
  openness numeric(3,2) NOT NULL,
  test_version text NOT NULL DEFAULT 'bfi-10',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS personality_results_user_id_idx
  ON public.personality_results (user_id, created_at DESC);

ALTER TABLE public.personality_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.personality_results FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.personality_results TO service_role;

COMMIT;
