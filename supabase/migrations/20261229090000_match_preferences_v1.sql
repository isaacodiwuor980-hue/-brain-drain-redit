-- Source only: apply during a reviewed migration window.
-- Languages and "friendship DNA" a person chooses for mutual matching.
-- Server-only. Turning mutual matching off deletes the row.

BEGIN;

CREATE TABLE IF NOT EXISTS public.match_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  languages text[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 5),
  dna jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(dna) = 'object' AND pg_column_size(dna) <= 2048),
  dna_version text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.match_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.match_preferences FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.match_preferences TO service_role;

CREATE OR REPLACE FUNCTION public.set_match_preferences_v1(
  p_uid uuid, p_languages text[], p_dna jsonb, p_dna_version text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  -- The row lock orders this write against a concurrent opt-out.
  PERFORM 1 FROM public.profiles WHERE id = p_uid AND mutual_match_opt_in = true FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'consent_required';
  END IF;
  INSERT INTO public.match_preferences (user_id, languages, dna, dna_version)
  VALUES (p_uid, COALESCE(p_languages, '{}'), COALESCE(p_dna, '{}'::jsonb), p_dna_version)
  ON CONFLICT (user_id) DO UPDATE
    SET languages = EXCLUDED.languages, dna = EXCLUDED.dna,
        dna_version = EXCLUDED.dna_version, updated_at = now();
  RETURN 'saved';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.clear_match_preferences_on_opt_out_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  DELETE FROM public.match_preferences WHERE user_id = NEW.id;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS profiles_clear_match_preferences_v1 ON public.profiles;
CREATE TRIGGER profiles_clear_match_preferences_v1
AFTER UPDATE OF mutual_match_opt_in ON public.profiles
FOR EACH ROW WHEN (NEW.mutual_match_opt_in IS NOT TRUE)
EXECUTE FUNCTION public.clear_match_preferences_on_opt_out_v1();

REVOKE ALL ON FUNCTION public.set_match_preferences_v1(uuid, text[], jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_match_preferences_v1(uuid, text[], jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.clear_match_preferences_on_opt_out_v1() FROM PUBLIC, anon, authenticated;

COMMIT;
