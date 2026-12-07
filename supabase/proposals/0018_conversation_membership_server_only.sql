-- Reference policy SQL for migrations 0030 and 0033 (conversation membership hardening).
-- Applied to BRAIN-DRAIN-STAGING as Supabase migration version 20261204144724.
-- Production remains unverified and must receive this as a separately reviewed
-- forward migration only after production schema and backup checks.
--
-- The baseline policies had three defects:
-- 1. Any authenticated user could add themselves to any conversation by ID.
-- 2. The membership SELECT policy queried conversation_participants from a
--    policy on that same table, causing recursive RLS evaluation.
-- 3. The message INSERT policy checked sender_id but not conversation membership.
--
-- Membership creation is server-only until a verified invitation/join API is
-- implemented. The predicate can test only the current caller's membership;
-- it cannot probe another user's membership by accepting an arbitrary user ID.
DO $$
BEGIN
  IF to_regclass('public.conversations') IS NULL
     OR to_regclass('public.conversation_participants') IS NULL
     OR to_regclass('public.messages') IS NULL THEN
    RAISE EXCEPTION 'conversation tables missing; migration stopped';
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.is_current_user_conversation_participant(
  p_conversation_id text
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.conversation_participants AS participant
     WHERE participant.conversation_id = p_conversation_id
       AND participant.user_id = auth.uid()
  );
$function$;

REVOKE ALL ON FUNCTION private.is_current_user_conversation_participant(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_current_user_conversation_participant(text)
  TO authenticated, service_role;

DROP POLICY IF EXISTS "participants can read membership"
  ON public.conversation_participants;
CREATE POLICY "participants can read membership"
  ON public.conversation_participants FOR SELECT TO authenticated
  USING (private.is_current_user_conversation_participant(conversation_id));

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
  ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = sender_id
    AND private.is_current_user_conversation_participant(conversation_id)
  );

DROP FUNCTION IF EXISTS public.is_current_user_conversation_participant(text);
