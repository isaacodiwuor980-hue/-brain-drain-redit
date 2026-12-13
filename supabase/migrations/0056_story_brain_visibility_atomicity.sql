-- Migration 0056: serialize Story publication against Brain privacy changes.
-- This SQL was previously applied on staging under the migration ledger name
-- story_brain_visibility_atomicity. The numeric filename keeps the fresh-chain
-- migration order unique after the messaging and profile-media migrations.
-- The API pre-check is retained for early feedback. This DB guard is the
-- authoritative boundary and keeps the public Brain row locked until Story
-- publication commits. A later privacy change is redacted by the Story reader.
-- Atomically publish a Story, consume its uploaded-media registry rows, and lock
-- the referenced Brain's public-visibility state for the duration of publication.
--
-- The orphan sweeper locks registry rows with FOR UPDATE SKIP LOCKED. Story
-- publication must take the same row locks before inserting metadata. If the
-- publisher wins, the sweeper skips the upload and the Story is committed
-- before the registry row is removed. If the sweeper wins, publication sees
-- the missing registry row and fails without creating a Story that points at
-- media already queued for deletion.
--
-- This closes a race that cannot be safely fixed with separate REST writes.

CREATE OR REPLACE FUNCTION public.create_shared_story_with_registered_uploads_v1(
  p_story_id text,
  p_owner_id uuid,
  p_author_name text,
  p_author_avatar text,
  p_story_type text,
  p_content text,
  p_attachments jsonb,
  p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  v_existing public.stories%ROWTYPE;
  v_story public.stories%ROWTYPE;
  v_attachment jsonb;
  v_kind text;
  v_path text;
  v_media_paths text[] := ARRAY[]::text[];
  v_inserted integer := 0;
  v_deleted integer := 0;
  v_brain_public boolean;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_story_id IS NULL OR p_story_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_owner_id IS NULL
     OR p_author_name IS NULL OR char_length(btrim(p_author_name)) NOT BETWEEN 1 AND 80
     OR (p_author_avatar IS NOT NULL AND char_length(p_author_avatar) > 2000)
     OR p_story_type IS NULL OR p_story_type NOT IN ('note', 'media')
     OR p_content IS NULL OR char_length(p_content) > 10000
     OR (p_brain_id IS NOT NULL AND p_brain_id !~ '^[A-Za-z0-9_-]{1,120}$') THEN
    RAISE EXCEPTION 'Invalid Story publication' USING ERRCODE = '22023';
  END IF;

  IF p_attachments IS NULL OR jsonb_typeof(p_attachments) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_attachments) > 10 THEN
    RAISE EXCEPTION 'Invalid Story attachments' USING ERRCODE = '22023';
  END IF;

  IF char_length(btrim(p_content)) = 0 AND jsonb_array_length(p_attachments) = 0 THEN
    RAISE EXCEPTION 'A Story needs content or an attachment' USING ERRCODE = '22023';
  END IF;

  -- Lock the Brain row so a concurrent privacy change cannot race Story
  -- publication. A private or deleted Brain is never attached to a new Story
  -- or returned by an idempotent replay after becoming private.
  IF p_brain_id IS NOT NULL THEN
    SELECT is_public INTO v_brain_public
      FROM public.brains
      WHERE id = p_brain_id
      FOR SHARE;

    IF NOT FOUND OR v_brain_public IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Only public Brains can be attached to a shared Story'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Defend the database boundary too; the API schema is not the transaction
  -- boundary for this owner/media invariant.
  FOR v_attachment IN SELECT value FROM jsonb_array_elements(p_attachments)
  LOOP
    IF jsonb_typeof(v_attachment) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_attachment->'kind') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_attachment->'url') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Invalid Story attachment' USING ERRCODE = '22023';
    END IF;

    v_kind := v_attachment->>'kind';
    v_path := v_attachment->>'url';

    IF v_kind NOT IN ('image', 'video', 'file', 'html', 'link', 'text') THEN
      RAISE EXCEPTION 'Invalid Story attachment kind' USING ERRCODE = '22023';
    END IF;

    IF v_kind IN ('image', 'video', 'file') THEN
      IF v_path IS NULL OR v_path !~ (
        '^' || p_owner_id::text ||
        '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|mp4|webm|pdf)$'
      ) THEN
        RAISE EXCEPTION 'Story media path is invalid for this owner' USING ERRCODE = '22023';
      END IF;

      IF NOT (v_path = ANY(v_media_paths)) THEN
        v_media_paths := array_append(v_media_paths, v_path);
      END IF;
    ELSIF v_kind = 'link' AND char_length(v_path) = 0 THEN
      RAISE EXCEPTION 'Story link is empty' USING ERRCODE = '22023';
    ELSIF v_kind IN ('html', 'text')
       AND char_length(coalesce(v_attachment->>'html', '')) > 10000 THEN
      RAISE EXCEPTION 'Story text attachment is too long' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- A prior successful request with the same stable ID is safe to replay.
  -- Any different owner or payload using that ID is a conflict.
  SELECT * INTO v_existing
    FROM public.stories
    WHERE id = p_story_id
    FOR UPDATE;

  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_owner_id
       OR v_existing.story_type IS DISTINCT FROM p_story_type
       OR v_existing.content IS DISTINCT FROM p_content
       OR v_existing.attachments IS DISTINCT FROM p_attachments
       OR v_existing.brain_id IS DISTINCT FROM p_brain_id
       OR v_existing.visibility IS DISTINCT FROM 'public' THEN
      RAISE EXCEPTION 'Story ID already belongs to a different publication' USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'id', v_existing.id, 'user_id', v_existing.user_id,
      'author_name', v_existing.author_name, 'author_avatar', v_existing.author_avatar,
      'story_type', v_existing.story_type, 'content', v_existing.content,
      'attachments', v_existing.attachments, 'brain_id', v_existing.brain_id,
      'created_at', v_existing.created_at, 'expires_at', v_existing.expires_at,
      'replayed', true
    );
  END IF;

  -- Lock every registered upload before writing the Story. The cleanup
  -- worker uses SKIP LOCKED, so it cannot queue a locked upload concurrently.
  FOREACH v_path IN ARRAY v_media_paths
  LOOP
    PERFORM 1
      FROM public.story_media_upload_registry
      WHERE owner_id = p_owner_id AND object_path = v_path
      FOR UPDATE;

    IF NOT FOUND THEN
      -- Another identical publication may have consumed the registry while
      -- this request waited for the row lock. Reconcile it as an idempotent
      -- replay rather than reporting a false expired-upload error.
      SELECT * INTO v_existing
        FROM public.stories
        WHERE id = p_story_id
        FOR UPDATE;

      IF FOUND THEN
        IF v_existing.user_id IS DISTINCT FROM p_owner_id
           OR v_existing.story_type IS DISTINCT FROM p_story_type
           OR v_existing.content IS DISTINCT FROM p_content
           OR v_existing.attachments IS DISTINCT FROM p_attachments
           OR v_existing.brain_id IS DISTINCT FROM p_brain_id
           OR v_existing.visibility IS DISTINCT FROM 'public' THEN
          RAISE EXCEPTION 'Story ID already belongs to a different publication' USING ERRCODE = '23505';
        END IF;

        RETURN jsonb_build_object(
          'id', v_existing.id, 'user_id', v_existing.user_id,
          'author_name', v_existing.author_name, 'author_avatar', v_existing.author_avatar,
          'story_type', v_existing.story_type, 'content', v_existing.content,
          'attachments', v_existing.attachments, 'brain_id', v_existing.brain_id,
          'created_at', v_existing.created_at, 'expires_at', v_existing.expires_at,
          'replayed', true
        );
      END IF;

      RAISE EXCEPTION 'Story media upload is no longer available; upload it again'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  INSERT INTO public.stories(
    id, user_id, author_name, author_avatar, story_type, content,
    attachments, brain_id, visibility, created_at, expires_at
  ) VALUES (
    p_story_id, p_owner_id, left(btrim(p_author_name), 80), p_author_avatar,
    p_story_type, p_content, p_attachments, p_brain_id, 'public',
    v_now, v_now + interval '24 hours'
  )
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_story;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 0 THEN
    -- Handles two concurrent requests that publish the same ID without media.
    SELECT * INTO v_existing
      FROM public.stories
      WHERE id = p_story_id
      FOR UPDATE;

    IF NOT FOUND
       OR v_existing.user_id IS DISTINCT FROM p_owner_id
       OR v_existing.story_type IS DISTINCT FROM p_story_type
       OR v_existing.content IS DISTINCT FROM p_content
       OR v_existing.attachments IS DISTINCT FROM p_attachments
       OR v_existing.brain_id IS DISTINCT FROM p_brain_id
       OR v_existing.visibility IS DISTINCT FROM 'public' THEN
      RAISE EXCEPTION 'Story ID already belongs to a different publication' USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'id', v_existing.id, 'user_id', v_existing.user_id,
      'author_name', v_existing.author_name, 'author_avatar', v_existing.author_avatar,
      'story_type', v_existing.story_type, 'content', v_existing.content,
      'attachments', v_existing.attachments, 'brain_id', v_existing.brain_id,
      'created_at', v_existing.created_at, 'expires_at', v_existing.expires_at,
      'replayed', true
    );
  END IF;

  IF cardinality(v_media_paths) > 0 THEN
    DELETE FROM public.story_media_upload_registry
      WHERE owner_id = p_owner_id AND object_path = ANY(v_media_paths);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    IF v_deleted <> cardinality(v_media_paths) THEN
      RAISE EXCEPTION 'Story upload registry changed during publication'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_story.id, 'user_id', v_story.user_id,
    'author_name', v_story.author_name, 'author_avatar', v_story.author_avatar,
    'story_type', v_story.story_type, 'content', v_story.content,
    'attachments', v_story.attachments, 'brain_id', v_story.brain_id,
    'created_at', v_story.created_at, 'expires_at', v_story.expires_at,
    'replayed', false
  );
END;
$func$;

REVOKE ALL ON FUNCTION public.create_shared_story_with_registered_uploads_v1(
  text, uuid, text, text, text, text, jsonb, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_shared_story_with_registered_uploads_v1(
  text, uuid, text, text, text, text, jsonb, text
) TO service_role;
