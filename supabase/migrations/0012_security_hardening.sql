-- Security hardening verified on isolated Supabase staging.
-- Keep private skills server-only, preserve caller RLS through feed view,
-- and prevent trigger/search helpers from being exposed as public RPCs.
ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS skills_published_read ON public.skills;
CREATE POLICY skills_published_read
  ON public.skills FOR SELECT TO anon, authenticated
  USING (status = 'published');

ALTER VIEW public.posts_with_counts SET (security_invoker = true);

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_post_comment_count() FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.handle_new_user() SET search_path = pg_catalog, public;
ALTER FUNCTION public.update_post_comment_count() SET search_path = pg_catalog, public;
ALTER FUNCTION public.touch_updated_at() SET search_path = pg_catalog, public;
ALTER FUNCTION public.skills_fts_update() SET search_path = pg_catalog, public;
ALTER FUNCTION public.match_skills(vector, integer, text) SET search_path = pg_catalog, public;

REVOKE ALL ON FUNCTION public.match_skills(vector, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_skills(vector, integer, text) TO service_role;
