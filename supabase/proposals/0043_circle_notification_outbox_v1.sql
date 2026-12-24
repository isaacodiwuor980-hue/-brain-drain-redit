-- PROPOSAL ONLY — do not apply.
--
-- Item K: Circle notification preferences and transactional delivery outbox.
-- Respects per-Circle muted / mentions_only / all delivery levels and deduplicates
-- deliveries per source event.

BEGIN;

CREATE TABLE IF NOT EXISTS public.circle_notification_preferences_v1 (
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  delivery_level text NOT NULL DEFAULT 'all' CHECK (delivery_level IN ('all', 'mentions_only', 'muted')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.circle_notification_outbox_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('checkin', 'event', 'moderation', 'mention')),
  source_event_id text NOT NULL CHECK (length(btrim(source_event_id)) BETWEEN 1 AND 128),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead_letter')),
  attempt_count integer NOT NULL DEFAULT 0,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, recipient_user_id, event_type, source_event_id)
);

CREATE INDEX IF NOT EXISTS circle_notification_outbox_pending_idx
  ON public.circle_notification_outbox_v1 (status, created_at ASC)
  WHERE status = 'pending';

REVOKE ALL ON TABLE public.circle_notification_preferences_v1 FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.circle_notification_outbox_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.circle_notification_preferences_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.circle_notification_outbox_v1 ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.set_circle_notification_preference_v1(
  p_community_id text,
  p_user_id uuid,
  p_delivery_level text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF p_community_id IS NULL OR p_user_id IS NULL
     OR p_delivery_level NOT IN ('all', 'mentions_only', 'muted') THEN
    RAISE EXCEPTION 'Invalid notification preference' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.circle_notification_preferences_v1 (community_id, user_id, delivery_level, updated_at)
  VALUES (p_community_id, p_user_id, p_delivery_level, now())
  ON CONFLICT (community_id, user_id) DO UPDATE
    SET delivery_level = EXCLUDED.delivery_level,
        updated_at = now();

  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.enqueue_circle_notification_v1(
  p_community_id text,
  p_actor_user_id uuid,
  p_event_type text,
  p_source_event_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_count integer;
BEGIN
  IF p_community_id IS NULL OR p_actor_user_id IS NULL
     OR p_event_type NOT IN ('checkin', 'event', 'moderation', 'mention')
     OR length(btrim(coalesce(p_source_event_id, ''))) = 0 THEN
    RAISE EXCEPTION 'Invalid notification event' USING ERRCODE = '22023';
  END IF;

  WITH inserted AS (
    INSERT INTO public.circle_notification_outbox_v1 (
      community_id, recipient_user_id, actor_user_id, event_type, source_event_id
    )
    SELECT
      m.community_id,
      m.user_id,
      p_actor_user_id,
      p_event_type,
      btrim(p_source_event_id)
    FROM public.community_members AS m
    LEFT JOIN public.circle_notification_preferences_v1 AS pref
      ON pref.community_id = m.community_id AND pref.user_id = m.user_id
    WHERE m.community_id = p_community_id
      AND m.membership_status = 'active'
      AND m.user_id <> p_actor_user_id
      AND coalesce(pref.delivery_level, 'all') <> 'muted'
      AND (coalesce(pref.delivery_level, 'all') = 'all' OR p_event_type = 'mention')
    ON CONFLICT (community_id, recipient_user_id, event_type, source_event_id) DO NOTHING
    RETURNING id
  )
  SELECT count(*)::integer INTO v_count FROM inserted;

  RETURN v_count;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.mark_circle_notification_delivered_v1(
  p_outbox_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  UPDATE public.circle_notification_outbox_v1
  SET status = 'delivered',
      attempt_count = attempt_count + 1,
      delivered_at = coalesce(delivered_at, now())
  WHERE id = p_outbox_id
    AND status = 'pending';

  RETURN FOUND;
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_circle_notification_preference_v1(text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_circle_notification_v1(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_circle_notification_delivered_v1(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_circle_notification_preference_v1(text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.enqueue_circle_notification_v1(text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_circle_notification_delivered_v1(uuid) TO service_role;

COMMIT;
