-- Make owner-initiated Story deletion use the same durable media outbox
-- as expiry cleanup. Story metadata and object paths are committed atomically.
CREATE OR REPLACE FUNCTION public.delete_story_with_media_cleanup_v1(
  p_story_id text,
  p_owner_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  story_row public.stories%ROWTYPE;
  attachment jsonb;
  media_path text;
  queued_count integer := 0;
  inserted_count integer := 0;
  deleted_count integer := 0;
BEGIN
  IF p_story_id IS NULL OR p_story_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Story deletion request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO story_row
  FROM public.stories
  WHERE id = p_story_id AND user_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('deleted', false, 'queuedMedia', 0);
  END IF;

  IF jsonb_typeof(story_row.attachments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Story attachments are invalid' USING ERRCODE = '22023';
  END IF;

  -- Validate every media path before queueing or deleting anything. Malformed
  -- legacy paths preserve the Story row for manual repair instead of risking
  -- deleting another account's object.
  FOR attachment IN
    SELECT value
    FROM jsonb_array_elements(story_row.attachments)
  LOOP
    IF attachment->>'kind' IN ('image', 'video', 'file') THEN
      media_path := attachment->>'url';
      IF media_path IS NULL
         OR media_path !~ (
           '^' || p_owner_id::text ||
           '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|gif|mp4|webm|pdf)$'
         ) THEN
        RAISE EXCEPTION 'Story media path cannot be safely removed' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  FOR attachment IN
    SELECT value
    FROM jsonb_array_elements(story_row.attachments)
  LOOP
    IF attachment->>'kind' IN ('image', 'video', 'file') THEN
      media_path := attachment->>'url';
      INSERT INTO public.story_media_cleanup_jobs(story_id, owner_id, object_path)
      VALUES (story_row.id, p_owner_id, media_path)
      ON CONFLICT (story_id, object_path) DO NOTHING;

      GET DIAGNOSTICS inserted_count = ROW_COUNT;
      queued_count := queued_count + inserted_count;
    END IF;
  END LOOP;

  DELETE FROM public.stories
  WHERE id = p_story_id AND user_id = p_owner_id;

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  IF deleted_count <> 1 THEN
    RAISE EXCEPTION 'Story deletion could not be confirmed' USING ERRCODE = '40001';
  END IF;

  RETURN jsonb_build_object('deleted', true, 'queuedMedia', queued_count);
END;
$func$;

REVOKE ALL ON FUNCTION public.delete_story_with_media_cleanup_v1(text,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_story_with_media_cleanup_v1(text,uuid)
  TO service_role;
