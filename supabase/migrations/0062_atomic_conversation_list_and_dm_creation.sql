-- Atomic shared-conversation discovery and deterministic DM creation.
--
-- Stop before creating any RPC if an older/manual deployment has the
-- text-keyed user_follows table described in the historical schema snapshot.
-- Migration 0028's UUID-native graph is a separate schema contract; never
-- cast/guess text Firebase subjects into auth.users UUIDs or merge the two.
DO $user_follow_uuid_schema_guard$
DECLARE
  follower_type oid;
  following_type oid;
BEGIN
  SELECT a.atttypid INTO follower_type
    FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.user_follows')
      AND a.attname = 'follower_id'
      AND a.attnum > 0
      AND NOT a.attisdropped;

  SELECT a.atttypid INTO following_type
    FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.user_follows')
      AND a.attname = 'following_id'
      AND a.attnum > 0
      AND NOT a.attisdropped;

  IF follower_type IS DISTINCT FROM 'uuid'::regtype
     OR following_type IS DISTINCT FROM 'uuid'::regtype THEN
    RAISE EXCEPTION '0062 stopped: public.user_follows must have UUID follower_id/following_id from migration 0028; reconcile schema and ownership before applying';
  END IF;
END;
$user_follow_uuid_schema_guard$;

-- The previous route used multiple service-role requests to:
--   1) read the caller's participant rows,
--   2) read conversations,
--   3) read each conversation's participants,
--   4) check a follow relationship,
--   5) insert a conversation, then participants.
-- These separate requests permit membership/follow revocation and partial
-- creation races. The functions below keep those decisions and writes in a
-- single transaction. Every p_viewer/p_creator value must be supplied from
-- the verified Firebase -> Supabase identity map by the API server.

CREATE OR REPLACE FUNCTION public.list_conversations_for_member_v1(
  p_viewer_id uuid,
  p_limit integer DEFAULT 200
)
RETURNS TABLE (
  id text,
  last_message text,
  last_message_at timestamptz,
  is_brain boolean,
  created_at timestamptz,
  participant_ids uuid[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
SET row_security = off
AS $function$
BEGIN
  IF p_viewer_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Invalid conversation list request' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH viewer_memberships AS MATERIALIZED (
    SELECT participant.conversation_id, participant.joined_at
      FROM public.conversation_participants AS participant
     WHERE participant.user_id = p_viewer_id
     ORDER BY participant.joined_at DESC, participant.conversation_id
     LIMIT (p_limit + 1)
     FOR KEY SHARE
  ),
  selected AS (
    SELECT conversation.id, conversation.last_message,
           conversation.last_message_at, conversation.is_brain,
           conversation.created_at
      FROM viewer_memberships AS membership
      JOIN public.conversations AS conversation
        ON conversation.id = membership.conversation_id
  ),
  member_sets AS (
    SELECT participant.conversation_id,
           array_agg(participant.user_id ORDER BY participant.joined_at, participant.user_id) AS participant_ids
      FROM public.conversation_participants AS participant
      JOIN selected ON selected.id = participant.conversation_id
     GROUP BY participant.conversation_id
  )
  SELECT selected.id, selected.last_message, selected.last_message_at,
         selected.is_brain, selected.created_at, member_sets.participant_ids
    FROM selected
    JOIN member_sets ON member_sets.conversation_id = selected.id
   ORDER BY selected.last_message_at DESC NULLS LAST,
            selected.created_at DESC, selected.id
   LIMIT (p_limit + 1);
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_direct_conversation_v1(
  p_creator_id uuid,
  p_recipient_id uuid,
  p_conversation_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
SET row_security = off
AS $function$
DECLARE
  v_first uuid;
  v_second uuid;
  v_expected_id text;
  v_created boolean := false;
  v_inserted_id text;
  v_members uuid[];
  v_result jsonb;
BEGIN
  IF p_creator_id IS NULL OR p_recipient_id IS NULL
     OR p_creator_id = p_recipient_id
     OR p_conversation_id IS NULL
     OR p_conversation_id !~ '^dm-[0-9a-f]{40}$' THEN
    RAISE EXCEPTION 'Invalid direct-message conversation request' USING ERRCODE = '22023';
  END IF;

  v_first := least(p_creator_id, p_recipient_id);
  v_second := greatest(p_creator_id, p_recipient_id);
  v_expected_id := 'dm-' || left(encode(sha256(convert_to(v_first::text || ':' || v_second::text, 'UTF8')), 'hex'), 40);

  IF p_conversation_id <> v_expected_id THEN
    RAISE EXCEPTION 'Invalid direct-message conversation identifier' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_first::text || ':' || v_second::text, 0));

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_creator_id)
     OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_recipient_id) THEN
    RAISE EXCEPTION 'Conversation participant unavailable' USING ERRCODE = 'P0002';
  END IF;

  -- Follow eligibility is checked and locked in the same transaction as
  -- membership creation. A concurrent unfollow must wait until this commits.
  PERFORM 1
    FROM public.user_follows AS follow_edge
   WHERE (follow_edge.follower_id = p_creator_id AND follow_edge.following_id = p_recipient_id)
      OR (follow_edge.follower_id = p_recipient_id AND follow_edge.following_id = p_creator_id)
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Follow relationship required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.conversations(id, last_message, last_message_at, unread_count, is_brain, created_at)
  VALUES (p_conversation_id, NULL, NULL, 0, false, clock_timestamp())
  ON CONFLICT (id) DO NOTHING
  RETURNING conversations.id INTO v_inserted_id;

  v_created := FOUND;

  IF v_created THEN
    INSERT INTO public.conversation_participants(conversation_id, user_id, role)
    VALUES (p_conversation_id, v_first, 'member'),
           (p_conversation_id, v_second, 'member');
  ELSE
    -- Never repair an unexpected partial/foreign pair by adding a caller to
    -- a conversation row that already exists. Treat it as inconsistent data.
    PERFORM 1
      FROM public.conversation_participants AS participant
     WHERE participant.conversation_id = p_conversation_id
     FOR KEY SHARE;

    SELECT array_agg(participant.user_id ORDER BY participant.user_id)
      INTO v_members
      FROM public.conversation_participants AS participant
     WHERE participant.conversation_id = p_conversation_id;

    IF v_members IS DISTINCT FROM ARRAY[v_first, v_second]::uuid[] THEN
      RAISE EXCEPTION 'Existing conversation membership is inconsistent' USING ERRCODE = '23505';
    END IF;
  END IF;

  SELECT jsonb_build_object(
    'id', conversation.id,
    'last_message', conversation.last_message,
    'last_message_at', conversation.last_message_at,
    'is_brain', conversation.is_brain,
    'created_at', conversation.created_at,
    'participant_ids', ARRAY(
      SELECT participant.user_id
        FROM public.conversation_participants AS participant
       WHERE participant.conversation_id = conversation.id
       ORDER BY participant.joined_at, participant.user_id
    ),
    'created', v_created
  )
    INTO v_result
    FROM public.conversations AS conversation
   WHERE conversation.id = p_conversation_id;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_conversations_for_member_v1(uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_direct_conversation_v1(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_conversations_for_member_v1(uuid,integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.create_direct_conversation_v1(uuid,uuid,text)
  TO service_role;

-- All message/conversation mutations now go through database transactions.
-- Keep service_role reads for any operational inspection, but stale API code
-- and future generic service handlers can no longer write these tables.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.conversations, public.conversation_participants, public.messages
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.conversations, public.conversation_participants, public.messages
  TO service_role;
