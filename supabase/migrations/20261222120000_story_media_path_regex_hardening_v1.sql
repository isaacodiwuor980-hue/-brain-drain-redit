-- Forward correction for the Story upload cleanup RPC.
-- Staging's deployed function used an unescaped dot in the extension separator,
-- allowing any single character between the UUID and extension. [.] is explicit
-- and avoids string-escape ambiguity across migration clients.
-- This migration is safe on both projects and changes no rows.

BEGIN;

CREATE OR REPLACE FUNCTION public.queue_unpublished_story_media_delete_v1(
  p_owner_id uuid,
  p_object_paths text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  v_path text;
  v_upload public.story_media_upload_registry%ROWTYPE;
  v_queued integer := 0;
  v_queued_paths text[] := ARRAY[]::text[];
BEGIN
  IF p_owner_id IS NULL
     OR p_object_paths IS NULL
     OR cardinality(p_object_paths) NOT BETWEEN 1 AND 10
     OR cardinality(p_object_paths) <> (
       SELECT count(DISTINCT item)::integer
       FROM unnest(p_object_paths) AS input(item)
     )
     OR EXISTS (
       SELECT 1
       FROM unnest(p_object_paths) AS input(item)
       WHERE item IS NULL
         OR item !~ (
           '^' || p_owner_id::text ||
           '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp|gif|mp4|webm|pdf)$'
         )
     ) THEN
    RAISE EXCEPTION 'Invalid Story media deletion request' USING ERRCODE = '22023';
  END IF;

  FOREACH v_path IN ARRAY p_object_paths
  LOOP
    -- Publication and orphan cleanup lock this same registry row. If this
    -- transaction wins, publication cannot consume the upload afterwards.
    SELECT * INTO v_upload
    FROM public.story_media_upload_registry
    WHERE owner_id = p_owner_id
      AND object_path = v_path
    FOR UPDATE;

    IF NOT FOUND THEN
      IF EXISTS (
        SELECT 1
        FROM public.stories s
        CROSS JOIN LATERAL jsonb_array_elements(s.attachments) a
        WHERE s.user_id = p_owner_id
          AND a->>'url' = v_path
          AND a->>'kind' IN ('image', 'video', 'file')
      ) THEN
        RAISE EXCEPTION 'Story media is already attached to a published Story'
          USING ERRCODE = '23514';
      END IF;

      RAISE EXCEPTION 'Story media upload is unavailable'
        USING ERRCODE = 'P0002';
    END IF;

    -- Do not trust registry membership alone if older or manually written
    -- rows attached media without consuming the registry record.
    IF EXISTS (
      SELECT 1
      FROM public.stories s
      CROSS JOIN LATERAL jsonb_array_elements(s.attachments) a
      WHERE s.user_id = p_owner_id
        AND a->>'url' = v_path
        AND a->>'kind' IN ('image', 'video', 'file')
    ) THEN
      RAISE EXCEPTION 'Story media is already attached to a published Story'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.story_media_cleanup_jobs(story_id, owner_id, object_path)
    VALUES ('upload-' || v_upload.upload_id::text, p_owner_id, v_path)
    ON CONFLICT (story_id, object_path) DO NOTHING;

    DELETE FROM public.story_media_upload_registry
    WHERE upload_id = v_upload.upload_id
      AND owner_id = p_owner_id
      AND object_path = v_path;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Story media upload changed during deletion'
        USING ERRCODE = '40001';
    END IF;

    v_queued := v_queued + 1;
    v_queued_paths := array_append(v_queued_paths, v_path);
  END LOOP;

  RETURN jsonb_build_object(
    'queued', v_queued,
    'paths', to_jsonb(v_queued_paths)
  );
END;
$func$;

REVOKE ALL ON FUNCTION public.queue_unpublished_story_media_delete_v1(uuid, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.queue_unpublished_story_media_delete_v1(uuid, text[])
  TO service_role;

COMMIT;
