-- Move the conversation-membership RLS helper out of the exposed API schema.
-- Applied to BRAIN-DRAIN-STAGING as migration version 20261204145827.
-- The policy still needs EXECUTE under the authenticated role, but PostgREST
-- must not expose the SECURITY DEFINER helper as a public RPC endpoint.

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

DROP POLICY IF EXISTS "participants can send messages as themselves"
  ON public.messages;
CREATE POLICY "participants can send messages as themselves"
  ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = sender_id
    AND private.is_current_user_conversation_participant(conversation_id)
  );

DROP FUNCTION IF EXISTS public.is_current_user_conversation_participant(text);
