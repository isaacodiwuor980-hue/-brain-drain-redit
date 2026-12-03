-- LOCAL REVIEW ONLY. Do not apply to a live database until the actual
-- conversations/messages schema, grants, role memberships, migration history,
-- backup/restore and every messaging write path have been reconciled and the
-- exact staging operation is separately authorized.
--
-- The baseline policies have three related defects:
-- 1. Any authenticated user can add themselves to any conversation by ID.
-- 2. The membership SELECT policy queries conversation_participants from a
--    policy on that same table, causing recursive RLS evaluation.
-- 3. The message INSERT policy checks sender_id but not conversation membership.
--
-- This proposal makes membership creation server-only, uses a narrowly scoped
-- SECURITY DEFINER predicate to test only the current caller's membership, and
-- requires that membership before a caller can read or send messages. The
-- predicate never accepts an arbitrary user ID and therefore cannot be used to
-- probe another person's membership. It does not implement an invite/join API.
DO $$
BEGIN
  IF to_regclass('public.conversations') IS NULL
     OR to_regclass('public.conversation_participants') IS NULL
     OR to_regclass('public.messages') IS NULL THEN
    RAISE EXCEPTION 'conversation tables missing; proposal stopped';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.is_current_user_conversation_participant(
  p_conversation_id text
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.conversation_participants AS participant
     WHERE participant.conversation_id = p_conversation_id
       AND participant.user_id = auth.uid()
  );
$function$;

REVOKE ALL ON FUNCTION public.is_current_user_conversation_participant(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_conversation_participant(text)
  TO authenticated, service_role;

DROP POLICY IF EXISTS "participants can read membership"
  ON public.conversation_participants;
CREATE POLICY "participants can read membership"
  ON public.conversation_participants FOR SELECT
  USING (public.is_current_user_conversation_participant(conversation_id));

DROP POLICY IF EXISTS "users can insert themselves into a conversation"
  ON public.conversation_participants;
REVOKE INSERT ON TABLE public.conversation_participants
  FROM PUBLIC, anon, authenticated;
GRANT INSERT ON TABLE public.conversation_participants TO service_role;

DROP POLICY IF EXISTS "users can send messages as themselves"
  ON public.messages;
DROP POLICY IF EXISTS "participants can send messages as themselves"
  ON public.messages;
CREATE POLICY "participants can send messages as themselves"
  ON public.messages FOR INSERT
  WITH CHECK (
    auth.uid() = sender_id
    AND public.is_current_user_conversation_participant(conversation_id)
  );
