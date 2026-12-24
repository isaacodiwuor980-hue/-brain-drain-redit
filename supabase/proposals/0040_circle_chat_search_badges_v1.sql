-- PROPOSAL ONLY — DO NOT APPLY UNREVIEWED.
-- Phase 2 Circle Parity: 50-member Circle topic chat (separate from 20-member DM
-- conversations), Circle-scoped search, and noncompetitive evidence-based badges.
-- Fails closed via service_role-only RPCs and shared_community_platform_v1.

INSERT INTO public.server_feature_flags (name, enabled)
VALUES ('shared_community_platform_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.community_chat_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,64}$'),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 80),
  topic text NOT NULL DEFAULT '' CHECK (length(topic) <= 240),
  max_participants integer NOT NULL DEFAULT 50 CHECK (max_participants BETWEEN 2 AND 50),
  is_archived boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, slug)
);

CREATE TABLE IF NOT EXISTS public.community_chat_participants (
  channel_id uuid NOT NULL REFERENCES public.community_chat_channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.community_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES public.community_chat_channels(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 5000),
  voice_note_path text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_chat_messages_page_idx
  ON public.community_chat_messages (channel_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.community_badges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  badge_key text NOT NULL CHECK (badge_key IN ('rising_contributor', 'visual_storyteller', 'group_expert')),
  evidence_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (community_id, user_id, badge_key)
);

REVOKE ALL ON TABLE public.community_chat_channels FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_chat_participants FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_chat_messages FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_badges FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.community_chat_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_chat_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_badges ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.create_community_chat_channel_v1(
  p_community_id text,
  p_actor_id uuid,
  p_slug text,
  p_title text,
  p_topic text,
  p_max_participants integer,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_slug IS NULL OR p_slug !~ '^[a-z0-9-]{2,64}$'
     OR length(btrim(coalesce(p_title, ''))) NOT BETWEEN 2 AND 80
     OR length(coalesce(p_topic, '')) > 240
     OR p_max_participants NOT BETWEEN 2 AND 50
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle chat channel' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_platform_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle platform features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Moderation capability required to create chat channels' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.community_chat_channels (
    community_id, slug, title, topic, max_participants, created_by, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_slug, btrim(p_title), coalesce(p_topic, ''), p_max_participants,
    p_actor_id, p_request_id, p_request_fingerprint
  )
  ON CONFLICT (community_id, slug) DO UPDATE
    SET title = EXCLUDED.title,
        topic = EXCLUDED.topic
  RETURNING id INTO v_id;

  INSERT INTO public.community_chat_participants (channel_id, user_id)
  VALUES (v_id, p_actor_id)
  ON CONFLICT DO NOTHING;

  RETURN v_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.create_community_chat_channel_v1(text, uuid, text, text, text, integer, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_community_chat_channel_v1(text, uuid, text, text, text, integer, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.join_community_chat_channel_v1(
  p_community_id text,
  p_channel_id uuid,
  p_actor_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_channel public.community_chat_channels%ROWTYPE;
  v_count integer;
BEGIN
  IF p_community_id IS NULL OR p_channel_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid chat join request' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_platform_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle platform features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members AS m
    WHERE m.community_id = p_community_id AND m.user_id = p_actor_id AND m.membership_status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS b
        WHERE b.community_id = p_community_id AND b.user_id = p_actor_id
          AND b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_channel FROM public.community_chat_channels
  WHERE id = p_channel_id AND community_id = p_community_id AND is_archived = false
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  IF EXISTS (SELECT 1 FROM public.community_chat_participants WHERE channel_id = p_channel_id AND user_id = p_actor_id) THEN
    RETURN 'already_joined';
  END IF;

  SELECT count(*)::integer INTO v_count FROM public.community_chat_participants WHERE channel_id = p_channel_id;
  IF v_count >= v_channel.max_participants THEN
    RETURN 'channel_full';
  END IF;

  INSERT INTO public.community_chat_participants (channel_id, user_id) VALUES (p_channel_id, p_actor_id);
  RETURN 'joined';
END;
$fn$;

REVOKE ALL ON FUNCTION public.join_community_chat_channel_v1(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_community_chat_channel_v1(text, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.post_community_chat_message_v1(
  p_community_id text,
  p_channel_id uuid,
  p_actor_id uuid,
  p_message_id uuid,
  p_content text
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_created_at timestamptz;
BEGIN
  IF p_community_id IS NULL OR p_channel_id IS NULL OR p_actor_id IS NULL OR p_message_id IS NULL
     OR length(btrim(coalesce(p_content, ''))) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Invalid Circle chat message' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_platform_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle platform features are disabled' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_chat_participants AS p
    JOIN public.community_chat_channels AS c ON c.id = p.channel_id
    JOIN public.community_members AS m ON m.community_id = c.community_id AND m.user_id = p.user_id
    WHERE p.channel_id = p_channel_id
      AND c.community_id = p_community_id
      AND c.is_archived = false
      AND p.user_id = p_actor_id
      AND m.membership_status = 'active'
      AND m.role IN ('steward', 'curator', 'contributor')
  ) THEN
    RAISE EXCEPTION 'Joined contributor Circle membership required' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.community_member_bans
    WHERE community_id = p_community_id AND user_id = p_actor_id
      AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
  ) OR EXISTS (
    SELECT 1 FROM public.community_member_enforcements
    WHERE community_id = p_community_id AND user_id = p_actor_id
      AND enforcement_type IN ('mute', 'suspension')
      AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
  ) THEN
    RAISE EXCEPTION 'Muted or banned members cannot post messages' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.community_chat_messages (id, channel_id, sender_id, content)
  VALUES (p_message_id, p_channel_id, p_actor_id, btrim(p_content))
  ON CONFLICT (id) DO NOTHING
  RETURNING created_at INTO v_created_at;

  IF v_created_at IS NULL THEN
    SELECT created_at INTO v_created_at FROM public.community_chat_messages
    WHERE id = p_message_id AND channel_id = p_channel_id AND sender_id = p_actor_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Message ID collision' USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN v_created_at;
END;
$fn$;

REVOKE ALL ON FUNCTION public.post_community_chat_message_v1(text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_community_chat_message_v1(text, uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.search_community_content_v1(
  p_community_id text,
  p_actor_id uuid,
  p_query text,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  item_id text,
  item_kind text,
  title text,
  snippet text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_q text;
BEGIN
  v_q := btrim(coalesce(p_query, ''));
  IF p_community_id IS NULL OR p_actor_id IS NULL OR length(v_q) NOT BETWEEN 2 AND 160 THEN
    RAISE EXCEPTION 'Invalid Circle search query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_platform_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle platform features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT matches.item_id, matches.item_kind, matches.title, matches.snippet, matches.created_at
  FROM (
    SELECT f.id::text AS item_id, f.media_kind AS item_kind, f.title, left(f.description, 200) AS snippet, f.created_at
    FROM public.community_files AS f
    WHERE f.community_id = p_community_id AND f.deleted_at IS NULL
      AND (f.title ILIKE '%' || v_q || '%' OR f.description ILIKE '%' || v_q || '%')
    UNION ALL
    SELECT r.id::text AS item_id, 'rule'::text AS item_kind, r.title, left(r.description, 200) AS snippet, r.created_at
    FROM public.community_rules AS r
    WHERE r.community_id = p_community_id AND r.is_active = true
      AND (r.title ILIKE '%' || v_q || '%' OR r.description ILIKE '%' || v_q || '%')
    UNION ALL
    SELECT g.id::text AS item_id, 'guide'::text AS item_kind, g.title, left(g.summary, 200) AS snippet, g.created_at
    FROM public.community_guides AS g
    WHERE g.community_id = p_community_id
      AND (g.title ILIKE '%' || v_q || '%' OR g.summary ILIKE '%' || v_q || '%')
  ) AS matches
  ORDER BY matches.created_at DESC
  LIMIT LEAST(GREATEST(coalesce(p_limit, 20), 1), 50);
END;
$fn$;

REVOKE ALL ON FUNCTION public.search_community_content_v1(text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_community_content_v1(text, uuid, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.evaluate_and_award_community_badge_v1(
  p_community_id text,
  p_user_id uuid,
  p_badge_key text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_qualifies boolean := false;
  v_photo_count integer := 0;
  v_file_count integer := 0;
  v_evidence jsonb := '{}'::jsonb;
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL
     OR p_badge_key NOT IN ('rising_contributor', 'visual_storyteller', 'group_expert') THEN
    RAISE EXCEPTION 'Invalid Circle badge evaluation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_platform_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle platform features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members WHERE community_id = p_community_id AND user_id = p_user_id AND membership_status = 'active'
  ) THEN
    RETURN false;
  END IF;

  SELECT
    count(*) FILTER (WHERE media_kind = 'photo')::integer,
    count(*) FILTER (WHERE media_kind = 'file')::integer
  INTO v_photo_count, v_file_count
  FROM public.community_files
  WHERE community_id = p_community_id AND uploader_id = p_user_id AND deleted_at IS NULL;

  IF p_badge_key = 'visual_storyteller' THEN
    v_qualifies := v_photo_count >= 3;
    v_evidence := jsonb_build_object('verified_photo_count', v_photo_count);
  ELSIF p_badge_key = 'rising_contributor' THEN
    v_qualifies := (v_photo_count + v_file_count) >= 5;
    v_evidence := jsonb_build_object('verified_contributions', v_photo_count + v_file_count);
  ELSIF p_badge_key = 'group_expert' THEN
    v_qualifies := v_file_count >= 3 AND EXISTS (
      SELECT 1 FROM public.community_members
      WHERE community_id = p_community_id AND user_id = p_user_id AND role IN ('steward', 'curator') AND membership_status = 'active'
    );
    v_evidence := jsonb_build_object('verified_guides_or_files', v_file_count);
  END IF;

  IF NOT v_qualifies THEN
    RETURN false;
  END IF;

  INSERT INTO public.community_badges (community_id, user_id, badge_key, evidence_summary)
  VALUES (p_community_id, p_user_id, p_badge_key, v_evidence)
  ON CONFLICT (community_id, user_id, badge_key) DO UPDATE
    SET evidence_summary = EXCLUDED.evidence_summary,
        revoked_at = NULL;

  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.evaluate_and_award_community_badge_v1(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_and_award_community_badge_v1(text, uuid, text) TO service_role;
