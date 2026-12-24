-- PROPOSAL ONLY — do not apply.
--
-- Circle notification delivery.
--
-- Circles need to tell people things (a join request arrived, you were approved,
-- someone replied) without a mail server deployed in this project. This proposal
-- is the durable half: an outbox the API writes to inside the same transaction
-- as the event, and a worker that claims due rows and marks the outcome.
--
-- Rules encoded here:
--   * an event is enqueued once — `(owner_id, dedupe_key)` is unique, so a
--     retried request cannot send the same notification twice;
--   * claiming uses FOR UPDATE SKIP LOCKED, so two workers never send the same
--     row, and a crashed worker's row returns to the queue after `available_at`;
--   * delivery is at-least-once, which is the honest guarantee for email; the
--     dedupe key is what makes it effectively once for the reader;
--   * failures back off and stop after five attempts, with the last error kept
--     so the failure is visible instead of silent;
--   * nothing is dequeued when no transport is configured — the queue simply
--     stays queued and the API reports delivery unavailable.
--
-- Acceptance tests:
--   api-server/src/routes/circle-notifications.http.test.ts
--   api-server/src/routes/circle-notifications.migration.test.ts
--   api-server/src/lib/circle-notification-worker.test.ts

BEGIN;

CREATE TABLE IF NOT EXISTS public.circle_notification_outbox_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  circle_id text NOT NULL CHECK (length(circle_id) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN (
    'circle_join_request', 'circle_join_approved', 'circle_reply', 'circle_mention'
  )),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 8 AND 200),
  recipient_email text NOT NULL CHECK (recipient_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT circle_notification_outbox_v1_dedupe UNIQUE (owner_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_circle_notification_outbox_v1_due
  ON public.circle_notification_outbox_v1 (status, available_at);

CREATE INDEX IF NOT EXISTS idx_circle_notification_outbox_v1_owner
  ON public.circle_notification_outbox_v1 (owner_id, created_at DESC);

ALTER TABLE public.circle_notification_outbox_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.circle_notification_outbox_v1
  FROM PUBLIC, anon, authenticated, service_role;

-- ── Enqueue (called inside the event's transaction) ─────────────────────────
CREATE OR REPLACE FUNCTION public.enqueue_circle_notification_v1(
  p_owner uuid,
  p_circle text,
  p_kind text,
  p_payload jsonb,
  p_dedupe_key text,
  p_recipient_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $enqueue$
DECLARE
  v_id uuid;
BEGIN
  IF p_owner IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_owner) THEN
    RAISE EXCEPTION 'unknown owner' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.circle_notification_outbox_v1
    (owner_id, circle_id, kind, payload, dedupe_key, recipient_email)
  VALUES
    (p_owner, p_circle, p_kind, COALESCE(p_payload, '{}'::jsonb), p_dedupe_key, p_recipient_email)
  ON CONFLICT (owner_id, dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_id IS NULL THEN 'duplicate' ELSE 'queued' END,
    'id', v_id
  );
END;
$enqueue$;

-- ── Claim for delivery ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_circle_notifications_v1(p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $claim$
DECLARE
  v_rows jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
  END IF;

  WITH due AS (
    SELECT id
      FROM public.circle_notification_outbox_v1
     WHERE status = 'queued'
       AND available_at <= now()
     ORDER BY available_at ASC, created_at ASC
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.circle_notification_outbox_v1 AS outbox
       SET status = 'sending',
           attempts = outbox.attempts + 1
      FROM due
     WHERE outbox.id = due.id
    RETURNING outbox.id, outbox.owner_id, outbox.circle_id, outbox.kind,
              outbox.payload, outbox.recipient_email, outbox.attempts
  )
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'id', claimed.id,
               'owner_id', claimed.owner_id,
               'circle_id', claimed.circle_id,
               'kind', claimed.kind,
               'payload', claimed.payload,
               'recipient_email', claimed.recipient_email,
               'attempts', claimed.attempts
             ) ORDER BY claimed.id
           ),
           '[]'::jsonb
         )
    INTO v_rows
    FROM claimed;

  RETURN v_rows;
END;
$claim$;

-- ── Record the delivery outcome ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.complete_circle_notification_v1(
  p_id uuid,
  p_delivered boolean,
  p_error text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $complete$
DECLARE
  v_row public.circle_notification_outbox_v1%ROWTYPE;
BEGIN
  UPDATE public.circle_notification_outbox_v1
     SET status = CASE
                    WHEN p_delivered THEN 'sent'
                    WHEN attempts >= 5 THEN 'failed'
                    ELSE 'queued'
                  END,
         sent_at = CASE WHEN p_delivered THEN now() ELSE sent_at END,
         last_error = CASE WHEN p_delivered THEN NULL ELSE left(COALESCE(p_error, 'delivery failed'), 500) END,
         available_at = CASE
                          WHEN p_delivered OR attempts >= 5 THEN available_at
                          ELSE now() + make_interval(secs => least(3600, 30 * attempts))
                        END
   WHERE id = p_id
     AND status = 'sending'
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'notification is not in flight' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'status', v_row.status,
    'attempts', v_row.attempts,
    'available_at', v_row.available_at
  );
END;
$complete$;

-- ── Reader-facing list ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_circle_notifications_v1(
  p_owner uuid,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $list$
DECLARE
  v_rows jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'id', recent.id,
               'circle_id', recent.circle_id,
               'kind', recent.kind,
               'created_at', recent.created_at,
               'status', recent.status
             ) ORDER BY recent.created_at DESC
           ),
           '[]'::jsonb
         )
    INTO v_rows
    FROM (
      SELECT id, circle_id, kind, created_at, status
        FROM public.circle_notification_outbox_v1
       WHERE owner_id = p_owner
         AND status IN ('queued', 'sending', 'sent')
       ORDER BY created_at DESC
       LIMIT p_limit
    ) AS recent;

  RETURN v_rows;
END;
$list$;

REVOKE ALL ON FUNCTION public.enqueue_circle_notification_v1(uuid, text, text, jsonb, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.claim_circle_notifications_v1(integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_circle_notification_v1(uuid, boolean, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_circle_notifications_v1(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
