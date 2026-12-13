-- Reassert the weighted-vote cutover on databases where migration 0024
-- was already recorded before its source file gained the legacy-writer
-- revocations. Applied migrations are immutable in Supabase's ledger; editing
-- 0024 cannot update an existing project. Preserve legacy vote rows for audit.
DO $revoke_legacy_weighted_vote_paths$
BEGIN
  IF to_regprocedure('public.preview_reaction_state(uuid,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.preview_reaction_state(uuid,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.toggle_weighted_reaction(uuid,text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.toggle_post_reaction_atomic(text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.toggle_post_reaction_atomic(text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_post_reaction_atomic(text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_post_reaction_atomic(text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_tiered_post_vote(text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_tiered_post_vote(text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_tiered_post_vote_v2(text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_tiered_post_vote_v2(text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.experimental_set_vote_cas(text,text,text,bigint,uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.experimental_set_vote_cas(text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.experimental_set_vote_two_step(text,text,text,bigint,uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.experimental_set_vote_two_step(text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated, service_role';
  END IF;

  IF to_regclass('public.tiered_post_votes') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public.tiered_post_votes FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$revoke_legacy_weighted_vote_paths$;
