-- Atomic consent-checked writes for derived mutual-match signals.
--
-- A preflight read in the API is not sufficient: a concurrent opt-out could
-- clear a signal and then be followed by a stale write. These service-only
-- functions put the consent predicate inside the same UPDATE as each write.
-- This proposal remains unapplied until primary backup/restore and staging
-- two-account acceptance are complete.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Atomic mutual-match signals require public.profiles';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'profiles'
       AND column_name IN ('mutual_match_opt_in', 'comm_vector', 'h3_res8', 'h3_res6')
     GROUP BY table_schema, table_name
    HAVING count(*) = 4
  ) THEN
    RAISE EXCEPTION 'Atomic mutual-match signals require consent, communication and H3 profile fields';
  END IF;
END
$preflight$;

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
     OR p_h3_res8 !~ '^[0-9a-f]{15}$'
     OR p_h3_res6 !~ '^[0-9a-f]{15}$' THEN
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
     OR p_alpha::text IN ('NaN', 'Infinity', '-Infinity')
     OR EXISTS (
       SELECT 1 FROM unnest(p_sample) AS sample(value)
        WHERE sample.value IS NULL
           OR sample.value < 0 OR sample.value > 1
           OR sample.value::text IN ('NaN', 'Infinity', '-Infinity')
     ) THEN
    RAISE EXCEPTION 'record_mutual_match_comm_vector_v1 requires a user id, four normalized values and alpha in 0..1';
  END IF;

  UPDATE public.profiles
     SET comm_vector = CASE
       WHEN cardinality(comm_vector) = 4
        AND NOT EXISTS (
          SELECT 1 FROM unnest(comm_vector) AS stored(value)
           WHERE stored.value IS NULL
              OR stored.value < 0 OR stored.value > 1
              OR stored.value::text IN ('NaN', 'Infinity', '-Infinity')
        )
       THEN ARRAY[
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

REVOKE ALL ON FUNCTION public.set_mutual_match_h3_cells_v1(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_mutual_match_h3_cells_v1(uuid, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision)
  TO service_role;

COMMENT ON FUNCTION public.set_mutual_match_h3_cells_v1(uuid, text, text) IS
  'Service-role-only H3 write, conditioned on explicit mutual-match consent in the same row update.';
COMMENT ON FUNCTION public.record_mutual_match_comm_vector_v1(uuid, real[], double precision) IS
  'Service-role-only communication-style EMA; updates only while explicit mutual-match consent remains enabled. Invalid stored vectors are replaced by the new normalized sample.';

COMMIT;
