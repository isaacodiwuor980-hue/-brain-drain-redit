-- Source only: apply during a reviewed migration window.
-- New posts were seeded 'pending', and nothing approves them, so no one but the
-- author could see a shared post. Posts now publish at once and a moderator can
-- still hide or delete them with decide_post_moderation_v1.

BEGIN;

CREATE OR REPLACE FUNCTION public.seed_post_moderation_state_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $seed_moderation$
BEGIN
  INSERT INTO public.post_moderation_state(post_id, status)
  VALUES (NEW.id, 'visible')
  ON CONFLICT (post_id) DO NOTHING;
  RETURN NEW;
END
$seed_moderation$;

-- Only public posts still waiting. Hidden and deleted decisions are untouched.
UPDATE public.post_moderation_state AS state
SET status = 'visible', updated_at = now()
FROM public.posts AS post
WHERE post.id = state.post_id AND post.visibility = 'public' AND state.status = 'pending';

COMMIT;
