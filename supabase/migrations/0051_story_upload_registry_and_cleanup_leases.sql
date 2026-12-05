-- Register every owner-scoped upload before it reaches Storage. Failed or
-- abandoned uploads can then be discovered even when no Story row exists.
CREATE TABLE IF NOT EXISTS public.story_media_upload_registry (
  upload_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  object_path text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT story_media_upload_owner_path_check CHECK (
    object_path ~ (
      '^' || owner_id::text ||
      '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|gif|mp4|webm|pdf)$'
    )
  )
);

CREATE INDEX IF NOT EXISTS story_media_upload_registry_created_idx
  ON public.story_media_upload_registry(created_at, upload_id);

ALTER TABLE public.story_media_upload_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.story_media_upload_registry FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.story_media_upload_registry TO service_role;

-- Queue old uploads that are not referenced by a live Story. A cleanup job
-- already created by Story expiry/owner deletion wins, avoiding duplicate work.
CREATE OR REPLACE FUNCTION public.enqueue_orphan_story_media_cleanup_v1(
  p_now timestamptz,
  p_min_age_seconds integer,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  upload_row public.story_media_upload_registry%ROWTYPE;
  queued_count integer := 0;
  attached_count integer := 0;
  skipped_count integer := 0;
  has_more boolean := false;
BEGIN
  IF p_now IS NULL OR p_min_age_seconds IS NULL
     OR p_min_age_seconds NOT BETWEEN 300 AND 604800
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid orphan Story cleanup batch' USING ERRCODE = '22023';
  END IF;

  FOR upload_row IN
    SELECT *
    FROM public.story_media_upload_registry
    WHERE created_at <= p_now - make_interval(secs => p_min_age_seconds)
    ORDER BY created_at ASC, upload_id ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  LOOP
    IF upload_row.object_path !~ (
      '^' || upload_row.owner_id::text ||
      '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|gif|mp4|webm|pdf)$'
    ) THEN
      skipped_count := skipped_count + 1;
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.stories s
      CROSS JOIN LATERAL jsonb_array_elements(s.attachments) a
      WHERE s.user_id = upload_row.owner_id
        AND a->>'url' = upload_row.object_path
    ) THEN
      DELETE FROM public.story_media_upload_registry
      WHERE upload_id = upload_row.upload_id;
      attached_count := attached_count + 1;
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.story_media_cleanup_jobs j
      WHERE j.owner_id = upload_row.owner_id
        AND j.object_path = upload_row.object_path
    ) THEN
      INSERT INTO public.story_media_cleanup_jobs(story_id, owner_id, object_path)
      VALUES ('orphan-' || upload_row.upload_id::text, upload_row.owner_id, upload_row.object_path)
      ON CONFLICT (story_id, object_path) DO NOTHING;
      queued_count := queued_count + 1;
    END IF;

    DELETE FROM public.story_media_upload_registry
    WHERE upload_id = upload_row.upload_id;
  END LOOP;

  SELECT EXISTS (
    SELECT 1 FROM public.story_media_upload_registry
    WHERE created_at <= p_now - make_interval(secs => p_min_age_seconds)
  ) INTO has_more;

  RETURN jsonb_build_object(
    'queuedMedia', queued_count,
    'attachedUploadsCleared', attached_count,
    'skippedInvalidUploads', skipped_count,
    'hasMore', has_more
  );
END;
$func$;

-- Lease pending cleanup rows so overlapping scheduler requests never delete
-- the same object concurrently. Expired leases are reclaimable after a crash.
ALTER TABLE public.story_media_cleanup_jobs
  ADD COLUMN IF NOT EXISTS claim_token uuid,
  ADD COLUMN IF NOT EXISTS claimed_until timestamptz;

CREATE INDEX IF NOT EXISTS story_media_cleanup_claim_idx
  ON public.story_media_cleanup_jobs(next_attempt_at, claimed_until, created_at)
  WHERE completed_at IS NULL;

CREATE OR REPLACE FUNCTION public.claim_story_media_cleanup_jobs_v1(
  p_now timestamptz,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  job_rows jsonb;
  claimed_count integer;
BEGIN
  IF p_now IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid cleanup claim batch' USING ERRCODE = '22023';
  END IF;

  WITH candidates AS (
    SELECT job_id
    FROM public.story_media_cleanup_jobs
    WHERE completed_at IS NULL
      AND next_attempt_at <= p_now
      AND (claimed_until IS NULL OR claimed_until <= p_now)
    ORDER BY next_attempt_at ASC, created_at ASC, job_id ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.story_media_cleanup_jobs j
    SET claim_token = gen_random_uuid(),
        claimed_until = p_now + interval '5 minutes'
    FROM candidates c
    WHERE j.job_id = c.job_id
    RETURNING j.job_id, j.story_id, j.owner_id, j.object_path, j.attempts, j.claim_token
  )
  SELECT coalesce(jsonb_agg(to_jsonb(claimed)), '[]'::jsonb), count(*)::integer
  INTO job_rows, claimed_count
  FROM claimed;

  RETURN jsonb_build_object(
    'jobs', job_rows,
    'hasMore', claimed_count = p_limit
  );
END;
$func$;

DROP FUNCTION IF EXISTS public.complete_story_media_cleanup_job_v1(uuid);
CREATE OR REPLACE FUNCTION public.complete_story_media_cleanup_job_v1(
  p_job_id uuid,
  p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  changed integer;
BEGIN
  IF p_job_id IS NULL OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'Invalid cleanup claim' USING ERRCODE = '22023';
  END IF;

  UPDATE public.story_media_cleanup_jobs
  SET completed_at = coalesce(completed_at, now()),
      attempts = attempts + CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END,
      last_error_code = NULL,
      claim_token = NULL,
      claimed_until = NULL
  WHERE job_id = p_job_id
    AND claim_token = p_claim_token
    AND completed_at IS NULL;

  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$func$;

DROP FUNCTION IF EXISTS public.fail_story_media_cleanup_job_v1(uuid,text);
CREATE OR REPLACE FUNCTION public.fail_story_media_cleanup_job_v1(
  p_job_id uuid,
  p_claim_token uuid,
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
  IF p_job_id IS NULL OR p_claim_token IS NULL
     OR p_error_code IS NULL
     OR p_error_code NOT IN ('STORAGE_DELETE_FAILED','INVALID_OBJECT_PATH') THEN
    RAISE EXCEPTION 'Invalid cleanup failure state' USING ERRCODE = '22023';
  END IF;

  UPDATE public.story_media_cleanup_jobs
  SET attempts = attempts + 1,
      last_error_code = p_error_code,
      next_attempt_at = now() + make_interval(
        secs => least(3600::double precision, 30 * power(2, least(attempts, 7)))
      ),
      claim_token = NULL,
      claimed_until = NULL
  WHERE job_id = p_job_id
    AND claim_token = p_claim_token
    AND completed_at IS NULL;

  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$func$;

REVOKE ALL ON FUNCTION public.enqueue_orphan_story_media_cleanup_v1(timestamptz,integer,integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.claim_story_media_cleanup_jobs_v1(timestamptz,integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_story_media_cleanup_job_v1(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fail_story_media_cleanup_job_v1(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.enqueue_orphan_story_media_cleanup_v1(timestamptz,integer,integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_story_media_cleanup_jobs_v1(timestamptz,integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_story_media_cleanup_job_v1(uuid,uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_story_media_cleanup_job_v1(uuid,uuid,text)
  TO service_role;
