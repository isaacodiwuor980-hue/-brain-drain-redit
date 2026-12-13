-- Atomic authorization + keyset page read for shared conversation history.
--
-- Earlier API code checked conversation_participants, then used a separate
-- service-role SELECT on messages. Membership could be revoked between those
-- requests. This RPC takes a KEY SHARE lock on the caller's participant row
-- and returns the page in the same transaction. A concurrent membership
-- deletion must wait until the message page query finishes.
--
-- The API must supply p_viewer_id only from its Firebase -> Supabase mapping.
-- The service-role-only EXECUTE grant keeps clients from selecting another
-- caller by supplying an arbitrary UUID. This is not protection against a
-- compromised service_role credential or another trusted server with direct
-- table access; those remain part of the privileged-writer audit.

CREATE OR REPLACE FUNCTION public.read_conversation_messages_v1(
  p_conversation_id text,
  p_viewer_id uuid,
  p_before_created_at timestamptz,
  p_before_id text,
  p_limit integer
)
RETURNS TABLE (
  id text,
  conversation_id text,
  sender_id uuid,
  content text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
BEGIN
  IF p_conversation_id IS NULL
     OR p_conversation_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_viewer_id IS NULL
     OR p_limit IS NULL
     OR p_limit < 1 OR p_limit > 50
     OR ((p_before_created_at IS NULL) <> (p_before_id IS NULL))
     OR (p_before_id IS NOT NULL AND p_before_id !~ '^[0-9a-fA-F-]{36}$') THEN
    RAISE EXCEPTION 'Invalid conversation history request' USING ERRCODE = '22023';
  END IF;

  -- Lock current membership before reading any message row. A DELETE/UPDATE
  -- that revokes this membership cannot commit until this function completes.
  PERFORM 1
    FROM public.conversation_participants AS participant
   WHERE participant.conversation_id = p_conversation_id
     AND participant.user_id = p_viewer_id
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation membership required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    message.id::text,
    message.conversation_id,
    message.sender_id,
    message.content,
    message.created_at
  FROM public.messages AS message
  WHERE message.conversation_id = p_conversation_id
    AND (
      p_before_created_at IS NULL
      OR message.created_at < p_before_created_at
      OR (message.created_at = p_before_created_at AND message.id < p_before_id)
    )
  ORDER BY message.created_at DESC, message.id DESC
  LIMIT (p_limit + 1);
END;
$function$;

REVOKE ALL ON FUNCTION public.read_conversation_messages_v1(text,uuid,timestamptz,text,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_conversation_messages_v1(text,uuid,timestamptz,text,integer)
  TO service_role;

-- Sending already rechecks membership while holding a conversation row lock
-- in 0054. Reassert service-only access so no browser path can bypass the API.
REVOKE ALL ON FUNCTION public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)
  TO service_role;
