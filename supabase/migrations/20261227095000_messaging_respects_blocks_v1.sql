-- Source only: apply during a reviewed migration window.
-- Blocking someone also stops direct messages in both directions.

BEGIN;

CREATE OR REPLACE FUNCTION public.reject_blocked_message_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  -- Only two-person conversations: in a group, one block must not silence
  -- a member towards everyone else.
  IF (SELECT count(*) FROM public.conversation_participants AS p
       WHERE p.conversation_id = NEW.conversation_id) = 2
     AND EXISTS (
       SELECT 1
         FROM public.conversation_participants AS p
         JOIN public.user_blocks AS b
           ON (b.blocker_id = p.user_id AND b.blocked_id = NEW.sender_id)
           OR (b.blocker_id = NEW.sender_id AND b.blocked_id = p.user_id)
        WHERE p.conversation_id = NEW.conversation_id) THEN
    RAISE EXCEPTION 'Message not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.reject_blocked_message_v1() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS messages_reject_blocked_v1 ON public.messages;
CREATE TRIGGER messages_reject_blocked_v1
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.reject_blocked_message_v1();

COMMIT;
