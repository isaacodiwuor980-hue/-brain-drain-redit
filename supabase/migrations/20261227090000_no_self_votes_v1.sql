-- Source only: apply during a reviewed migration window.
-- An author cannot vote on their own post.

BEGIN;

CREATE OR REPLACE FUNCTION public.reject_self_vote_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF NEW.target_type = 'post'
     AND NEW.reaction_type IN ('upvote', 'downvote')
     AND EXISTS (SELECT 1 FROM public.posts AS p WHERE p.id = NEW.target_id AND p.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'Authors cannot vote on their own post' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.reject_self_vote_v1() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS reactions_reject_self_vote_v1 ON public.reactions;
CREATE TRIGGER reactions_reject_self_vote_v1
  BEFORE INSERT OR UPDATE OF reaction_type, user_id, target_id, target_type ON public.reactions
  FOR EACH ROW EXECUTE FUNCTION public.reject_self_vote_v1();

COMMIT;
