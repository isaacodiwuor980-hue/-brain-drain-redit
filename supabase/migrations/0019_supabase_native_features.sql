-- Supabase-native identity, private reaction storage, personality progress,
-- comment lifecycle fields, and private profile-media storage.
-- Additive by design: no existing user/content rows are deleted or remapped.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS cover_url text;

ALTER TABLE public.comments
  ADD COLUMN IF NOT EXISTS edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_comments_post_created_at
  ON public.comments(post_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_comments_parent_id
  ON public.comments(parent_id);

CREATE TABLE IF NOT EXISTS public.personality_progress (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.personality_progress ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.personality_progress FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.personality_progress TO service_role;

-- Individual reactions are private. All active reaction reads/writes go
-- through authenticated API routes using the server-only service role.
DROP POLICY IF EXISTS "reactions are readable by everyone" ON public.reactions;
DROP POLICY IF EXISTS reactions_insert_own ON public.reactions;
DROP POLICY IF EXISTS reactions_update_own ON public.reactions;
DROP POLICY IF EXISTS reactions_delete_own ON public.reactions;
REVOKE ALL ON TABLE public.reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.reactions TO service_role;
CREATE INDEX IF NOT EXISTS idx_reactions_target_user
  ON public.reactions(target_type, target_id, user_id);

-- The function serializes every change for one user/target pair, maintains
-- one direction at a time, and never returns vote totals or voter identities.
CREATE OR REPLACE FUNCTION public.toggle_weighted_reaction(
  p_user_id uuid,
  p_target_type text,
  p_target_id text,
  p_direction text,
  p_tier text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing_tier text;
  v_existing boolean := false;
  v_target_exists boolean := false;
BEGIN
  IF p_user_id IS NULL OR p_target_type IS NULL OR p_target_id IS NULL OR p_target_id = '' OR
     p_target_type NOT IN ('post', 'comment') THEN
    RAISE EXCEPTION 'Invalid reaction target' USING ERRCODE = '22023';
  END IF;

  IF p_direction IS NULL THEN
    IF p_tier IS NOT NULL THEN
      RAISE EXCEPTION 'Tier must be null when removing a vote' USING ERRCODE = '22023';
    END IF;
  ELSIF p_direction IN ('upvote', 'downvote') THEN
    IF p_tier NOT IN ('mouth', 'lunch', 'house', 'life') THEN
      RAISE EXCEPTION 'Invalid reaction tier' USING ERRCODE = '22023';
    END IF;
  ELSIF p_direction = 'repost' THEN
    IF p_target_type <> 'post' OR p_tier IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid repost request' USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid reaction direction' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_user_id::text || ':' || p_target_type || ':' || p_target_id, 0));

  IF p_target_type = 'post' THEN
    SELECT EXISTS(SELECT 1 FROM public.posts WHERE id = p_target_id) INTO v_target_exists;
  ELSE
    SELECT EXISTS(SELECT 1 FROM public.comments WHERE id = p_target_id AND deleted_at IS NULL) INTO v_target_exists;
  END IF;
  IF NOT v_target_exists THEN
    RAISE EXCEPTION 'Reaction target not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_direction IS NULL THEN
    DELETE FROM public.reactions
      WHERE target_type = p_target_type AND target_id = p_target_id
        AND user_id = p_user_id AND reaction_type IN ('upvote', 'downvote');
    RETURN jsonb_build_object('targetType', p_target_type, 'targetId', p_target_id, 'active', false, 'reactionType', null, 'tier', null);
  END IF;

  IF p_direction = 'repost' THEN
    SELECT EXISTS(
      SELECT 1 FROM public.reactions
      WHERE target_type = 'post' AND target_id = p_target_id
        AND user_id = p_user_id AND reaction_type = 'repost'
    ) INTO v_existing;
    IF v_existing THEN
      DELETE FROM public.reactions
        WHERE target_type = 'post' AND target_id = p_target_id
          AND user_id = p_user_id AND reaction_type = 'repost';
      RETURN jsonb_build_object('targetType', 'post', 'targetId', p_target_id, 'active', false, 'reactionType', 'repost', 'tier', null);
    END IF;
    INSERT INTO public.reactions(target_type, target_id, user_id, reaction_type, reaction_tier_source)
      VALUES ('post', p_target_id, p_user_id, 'repost', 'legacy_default');
    RETURN jsonb_build_object('targetType', 'post', 'targetId', p_target_id, 'active', true, 'reactionType', 'repost', 'tier', null);
  END IF;

  SELECT tier INTO v_existing_tier
    FROM public.reactions
    WHERE target_type = p_target_type AND target_id = p_target_id
      AND user_id = p_user_id AND reaction_type = p_direction
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;
  v_existing := FOUND;

  DELETE FROM public.reactions
    WHERE target_type = p_target_type AND target_id = p_target_id
      AND user_id = p_user_id AND reaction_type IN ('upvote', 'downvote');

  IF v_existing AND v_existing_tier = p_tier THEN
    RETURN jsonb_build_object('targetType', p_target_type, 'targetId', p_target_id, 'active', false, 'reactionType', p_direction, 'tier', p_tier);
  END IF;

  INSERT INTO public.reactions(target_type, target_id, user_id, reaction_type, tier, reaction_tier_source)
    VALUES (p_target_type, p_target_id, p_user_id, p_direction, p_tier, 'explicit_choice');
  RETURN jsonb_build_object('targetType', p_target_type, 'targetId', p_target_id, 'active', true, 'reactionType', p_direction, 'tier', p_tier);
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_weighted_reaction(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.toggle_weighted_reaction(uuid, text, text, text, text) TO service_role;

-- A public bucket is intentional for profile avatars/covers. Uploads and
-- replacements are limited to the authenticated owner folder.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'profile-media',
  'profile-media',
  true,
  2097152,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS profile_media_owner_select ON storage.objects;
DROP POLICY IF EXISTS profile_media_owner_insert ON storage.objects;
DROP POLICY IF EXISTS profile_media_owner_update ON storage.objects;
DROP POLICY IF EXISTS profile_media_owner_delete ON storage.objects;
CREATE POLICY profile_media_owner_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'profile-media' AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY profile_media_owner_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'profile-media' AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY profile_media_owner_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'profile-media' AND (storage.foldername(name))[1] = (select auth.uid())::text)
  WITH CHECK (bucket_id = 'profile-media' AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY profile_media_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'profile-media' AND (storage.foldername(name))[1] = (select auth.uid())::text);