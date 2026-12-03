-- Security hardening verified on isolated Supabase staging.
-- Skills are server-only: browser roles must not bypass API ownership/status checks.
DO $$
DECLARE policy_name text;
BEGIN
  IF to_regclass('public.skills') IS NULL THEN
    RAISE EXCEPTION 'public.skills is required for this migration';
  END IF;
  FOR policy_name IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'skills'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.skills', policy_name);
  END LOOP;
END $$;

ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.skills FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.skills TO service_role;

-- Preserve caller RLS when querying the feed view.
ALTER VIEW public.posts_with_counts SET (security_invoker = true);

-- These functions are trigger-only; do not expose them as PostgREST RPCs.
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_post_comment_count() FROM PUBLIC, anon, authenticated;

-- Pin search_path on functions found by the Supabase security advisor.
ALTER FUNCTION public.handle_new_user() SET search_path = pg_catalog, extensions, public;
ALTER FUNCTION public.update_post_comment_count() SET search_path = pg_catalog, extensions, public;
ALTER FUNCTION public.touch_updated_at() SET search_path = pg_catalog, extensions, public;
ALTER FUNCTION public.skills_fts_update() SET search_path = pg_catalog, extensions, public;

-- pgvector is optional in migration 0002. Do not make the whole security
-- migration fail when semantic search is disabled on a supported install.
DO $$
DECLARE function_signature regprocedure;
BEGIN
  FOR function_signature IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'match_skills'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, extensions, public', function_signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', function_signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', function_signature);
  END LOOP;
END $$;
