-- Atomic, idempotent shared-message creation.
-- API clients authenticate with Firebase; the API resolves the caller to a
-- Supabase UUID before invoking this service-role-only transaction.
-- This RPC rechecks membership inside the transaction; it does not trust a
-- conversation ID or sender UUID merely because the API supplied it.

CREATE OR REPLACE FUNCTION public.create_conversation_message_idempotent_v1(
  p_message_id uuid,
  p_conversation_id text,
  p_sender_id uuid,
  p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_conversation public.conversations%rowtype;
  v_message public.messages%rowtype;
  v_inserted boolean := false;
BEGIN
  IF p_message_id IS NULL
     OR p_conversation_id IS NULL
     OR p_conversation_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_sender_id IS NULL
     OR p_content IS NULL
     OR char_length(btrim(p_content)) < 1
     OR char_length(btrim(p_content)) > 5000 THEN
    RAISE EXCEPTION 'Invalid message' USING ERRCODE = '22023';
  END IF;

  -- Serialize sends per conversation and assign time after the lock is held.
  SELECT * INTO v_conversation
    FROM public.conversations
   WHERE id = p_conversation_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002';
  END IF;

  -- Validate membership in the same transaction as the insert.
  PERFORM 1
    FROM public.conversation_participants
   WHERE conversation_id = p_conversation_id
     AND user_id = p_sender_id
   FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation membership required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.messages(id, conversation_id, sender_id, content, created_at)
  VALUES (p_message_id::text, p_conversation_id, p_sender_id, btrim(p_content), clock_timestamp())
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_message;

  v_inserted := FOUND;
  IF NOT v_inserted THEN
    -- The unique index arbitrates same-ID writes even across different DMs.
    -- Accept an existing ID only when every immutable field matches.
    SELECT * INTO v_message
      FROM public.messages
     WHERE id = p_message_id::text
     FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Message could not be resolved after conflict' USING ERRCODE = '40001';
    END IF;
    IF v_message.conversation_id <> p_conversation_id
       OR v_message.sender_id IS DISTINCT FROM p_sender_id
       OR v_message.content <> btrim(p_content) THEN
      RAISE EXCEPTION 'Message ID is already used by another payload' USING ERRCODE = '23505';
    END IF;
  ELSE
    -- A replay cannot move an older message to the top of the conversation.
    UPDATE public.conversations
       SET last_message = left(v_message.content, 500),
           last_message_at = v_message.created_at
     WHERE id = p_conversation_id;
  END IF;

  RETURN jsonb_build_object(
    'id', v_message.id,
    'conversation_id', v_message.conversation_id,
    'sender_id', v_message.sender_id,
    'content', v_message.content,
    'created_at', v_message.created_at,
    'replayed', NOT v_inserted
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)
  TO service_role;
