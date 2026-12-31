-- Source only: apply during a reviewed migration window.
-- Reports reach a moderator instead of staying on the reporter's device.

BEGIN;

CREATE TABLE IF NOT EXISTS public.post_reports (
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  PRIMARY KEY (post_id, reporter_id)
);

CREATE INDEX IF NOT EXISTS post_reports_open_idx
  ON public.post_reports (created_at) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS post_reports_reporter_idx
  ON public.post_reports (reporter_id, created_at DESC);

ALTER TABLE public.post_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.post_reports TO service_role;

CREATE OR REPLACE FUNCTION public.submit_post_report_v1(p_post_id text, p_reporter_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_post_id IS NULL OR p_reporter_id IS NULL THEN
    RAISE EXCEPTION 'invalid report' USING ERRCODE = '22023';
  END IF;
  -- One answer for missing and hidden posts, so a report cannot probe for them.
  IF private.can_view_post_v1(p_post_id, p_reporter_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'post unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.post_reports r WHERE r.post_id = p_post_id AND r.reporter_id = p_reporter_id) THEN
    RETURN 'already_reported';
  END IF;
  -- Serialise one reporter so parallel requests cannot pass the daily cap.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_reporter_id::text, 7));
  IF (SELECT count(*) FROM public.post_reports r
       WHERE r.reporter_id = p_reporter_id AND r.created_at > now() - interval '1 day') >= 20 THEN
    RAISE EXCEPTION 'daily report limit' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.post_reports (post_id, reporter_id) VALUES (p_post_id, p_reporter_id)
  ON CONFLICT DO NOTHING;
  RETURN 'reported';
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_post_report_v1(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_post_report_v1(text, uuid) TO service_role;

COMMIT;
