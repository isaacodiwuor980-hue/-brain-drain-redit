-- Candidates ranked by mutual benefit before the pool is cut: two-way first,
-- then one-way, then nearby. v1 cut by account age, which could drop an older
-- two-way match. The caller passes every accepted spelling of its tags.
-- Keeps the v1 opt-in rule: only people who turned matching on can see or be
-- seen. Requires 20261218150000. Source only; not applied by this change.
CREATE OR REPLACE FUNCTION public.mutual_match_candidates_v2(
  p_uid uuid,
  p_offer_variants text[],
  p_need_variants text[],
  p_ring6 text[],
  p_ring8 text[],
  p_limit integer
) RETURNS SETOF uuid
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF p_uid IS NULL THEN
    RAISE EXCEPTION 'mutual_match_candidates_v2 requires a user id';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_uid AND mutual_match_opt_in = true) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT cand.id
    FROM public.profiles cand
    CROSS JOIN LATERAL (
      SELECT COALESCE(cand.offers_tags && p_need_variants, false) AS gives_me,
             COALESCE(cand.needs_tags && p_offer_variants, false) AS takes_from_me
    ) fit
   WHERE cand.is_discoverable
     AND cand.mutual_match_opt_in = true
     AND cand.id <> p_uid
     AND (
       -- No tags and no location: rank the whole discoverable set.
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

REVOKE ALL ON FUNCTION public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mutual_match_candidates_v2(uuid, text[], text[], text[], text[], integer)
  TO service_role;
