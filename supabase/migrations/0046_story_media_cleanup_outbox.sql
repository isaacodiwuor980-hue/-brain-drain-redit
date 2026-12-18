-- Durable Story media cleanup outbox. Expired Story rows are claimed and
-- deleted atomically with their media paths recorded here; Storage failures
-- can then retry without losing the object references.
CREATE TABLE IF NOT EXISTS public.story_media_cleanup_jobs (
  job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  story_id text NOT NULL,
  owner_id uuid NOT NULL,
  object_path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code text,
  completed_at timestamptz,
  CONSTRAINT story_media_cleanup_job_path_check CHECK (
    object_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|mp4|webm|pdf)$'
  ),
  CONSTRAINT story_media_cleanup_job_error_check CHECK (
    last_error_code IS NULL OR last_error_code IN ('STORAGE_DELETE_FAILED','INVALID_OBJECT_PATH')
  ),
  UNIQUE (story_id, object_path)
);

CREATE INDEX IF NOT EXISTS story_media_cleanup_pending_idx
  ON public.story_media_cleanup_jobs(next_attempt_at, created_at)
  WHERE completed_at IS NULL;

ALTER TABLE public.story_media_cleanup_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.story_media_cleanup_jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.story_media_cleanup_jobs TO service_role;

CREATE OR REPLACE FUNCTION public.enqueue_expired_story_media_cleanup_v1(
  p_now timestamptz,
  p_limit integer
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
  story_valid boolean;
  processed_count integer := 0;
  deleted_count integer := 0;
  queued_count integer := 0;
  skipped_count integer := 0;
  inserted_count integer := 0;
BEGIN
  IF p_now IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid Story cleanup batch' USING ERRCODE = '22023';
  END IF;

  FOR story_row IN
    SELECT *
    FROM public.stories
    WHERE expires_at <= p_now
    ORDER BY expires_at ASC, id ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  LOOP
    processed_count := processed_count + 1;
    story_valid := true;

    -- Validate every stored media path before deleting the Story row. A
    -- malformed legacy attachment keeps its row so an operator can repair it.
    FOR attachment IN
      SELECT value
      FROM jsonb_array_elements(story_row.attachments)
    LOOP
      IF attachment->>'kind' IN ('image','video','file') THEN
        media_path := attachment->>'url';
        IF media_path IS NULL
           OR media_path !~ (
             '^' || story_row.user_id::text ||
             '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|mp4|webm|pdf)$'
           ) THEN
          story_valid := false;
          EXIT;
        END IF;
      END IF;
    END LOOP;

    IF NOT story_valid THEN
      skipped_count := skipped_count + 1;
      CONTINUE;
    END IF;

    FOR attachment IN
      SELECT value
      FROM jsonb_array_elements(story_row.attachments)
    LOOP
      IF attachment->>'kind' IN ('image','video','file') THEN
        media_path := attachment->>'url';
        INSERT INTO public.story_media_cleanup_jobs(story_id, owner_id, object_path)
        VALUES (story_row.id, story_row.user_id, media_path)
        ON CONFLICT (story_id, object_path) DO NOTHING;

        GET DIAGNOSTICS inserted_count = ROW_COUNT;
        queued_count := queued_count + inserted_count;
      END IF;
    END LOOP;

    DELETE FROM public.stories
    WHERE id = story_row.id AND expires_at <= p_now;

    GET DIAGNOSTICS inserted_count = ROW_COUNT;
    deleted_count := deleted_count + inserted_count;
  END LOOP;

  RETURN jsonb_build_object(
    'processed', processed_count,
    'deletedStories', deleted_count,
    'queuedMedia', queued_count,
    'skippedInvalidStories', skipped_count,
    'hasMore', processed_count = p_limit
  );
END;
$func$;

CREATE OR REPLACE FUNCTION public.complete_story_media_cleanup_job_v1(p_job_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  changed integer;
BEGIN
  IF p_job_id IS NULL THEN
    RAISE EXCEPTION 'Invalid cleanup job ID' USING ERRCODE = '22023';
  END IF;

  UPDATE public.story_media_cleanup_jobs
  SET completed_at = coalesce(completed_at, now()),
      attempts = attempts + CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END,
      last_error_code = NULL
  WHERE job_id = p_job_id;

  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$func$;

CREATE OR REPLACE FUNCTION public.fail_story_media_cleanup_job_v1(
  p_job_id uuid,
  p_error_code text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  changed integer;
BEGIN
  IF p_job_id IS NULL
     OR p_error_code IS NULL
     OR p_error_code NOT IN ('STORAGE_DELETE_FAILED','INVALID_OBJECT_PATH') THEN
    RAISE EXCEPTION 'Invalid cleanup failure state' USING ERRCODE = '22023';
  END IF;

  UPDATE public.story_media_cleanup_jobs
  SET attempts = attempts + 1,
      last_error_code = p_error_code,
      next_attempt_at = now() + make_interval(
        secs => least(3600::double precision, 30 * power(2, least(attempts, 7)))
      )
  WHERE job_id = p_job_id AND completed_at IS NULL;

  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$func$;

REVOKE ALL ON FUNCTION public.enqueue_expired_story_media_cleanup_v1(timestamptz,integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_story_media_cleanup_job_v1(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fail_story_media_cleanup_job_v1(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.enqueue_expired_story_media_cleanup_v1(timestamptz,integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_story_media_cleanup_job_v1(uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_story_media_cleanup_job_v1(uuid,text)
  TO service_role;
