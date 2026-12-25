-- PROPOSAL ONLY — do not apply.
--
-- Item N: Circle-bound live rooms with Circle-ID path matching, active membership
-- enforcement, and unanimous recording consent gating.

BEGIN;

CREATE TABLE IF NOT EXISTS public.circle_live_rooms_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  host_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 120),
  recording_active boolean NOT NULL DEFAULT false,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.circle_live_room_participants_v1 (
  room_id uuid NOT NULL REFERENCES public.circle_live_rooms_v1(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recording_consent boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  PRIMARY KEY (room_id, user_id)
);

REVOKE ALL ON TABLE public.circle_live_rooms_v1 FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.circle_live_room_participants_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.circle_live_rooms_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.circle_live_room_participants_v1 ENABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS public.join_circle_live_room_v1(uuid, uuid);
DROP FUNCTION IF EXISTS public.set_live_room_recording_consent_v1(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.start_circle_live_room_recording_v1(uuid, uuid);

CREATE OR REPLACE FUNCTION public.join_circle_live_room_v1(
  p_room_id uuid,
  p_community_id text,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_room public.circle_live_rooms_v1%ROWTYPE;
BEGIN
  IF p_room_id IS NULL OR length(btrim(coalesce(p_community_id, ''))) = 0 OR p_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_room FROM public.circle_live_rooms_v1
  WHERE id = p_room_id
    AND community_id = btrim(p_community_id)
    AND ended_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members AS m
    WHERE m.community_id = v_room.community_id
      AND m.user_id = p_user_id
      AND m.membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required to join live room' USING ERRCODE = '42501';
  END IF;

  -- New participant defaults to recording_consent = false, halting active recording.
  INSERT INTO public.circle_live_room_participants_v1 (room_id, user_id, recording_consent, left_at)
  VALUES (p_room_id, p_user_id, false, NULL)
  ON CONFLICT (room_id, user_id) DO UPDATE
    SET recording_consent = false,
        left_at = NULL,
        joined_at = now();

  UPDATE public.circle_live_rooms_v1 SET recording_active = false WHERE id = p_room_id;
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.set_live_room_recording_consent_v1(
  p_room_id uuid,
  p_community_id text,
  p_user_id uuid,
  p_consent boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF p_room_id IS NULL OR length(btrim(coalesce(p_community_id, ''))) = 0 OR p_user_id IS NULL THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.circle_live_rooms_v1 AS r
    WHERE r.id = p_room_id
      AND r.community_id = btrim(p_community_id)
      AND r.ended_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.circle_live_room_participants_v1
  SET recording_consent = coalesce(p_consent, false)
  WHERE room_id = p_room_id AND user_id = p_user_id AND left_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT coalesce(p_consent, false) THEN
    UPDATE public.circle_live_rooms_v1 SET recording_active = false WHERE id = p_room_id;
  END IF;
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.start_circle_live_room_recording_v1(
  p_room_id uuid,
  p_community_id text,
  p_actor_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_room public.circle_live_rooms_v1%ROWTYPE;
BEGIN
  IF p_room_id IS NULL OR length(btrim(coalesce(p_community_id, ''))) = 0 OR p_actor_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_room FROM public.circle_live_rooms_v1
  WHERE id = p_room_id
    AND community_id = btrim(p_community_id)
    AND ended_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_room.host_user_id IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the active live room host can start recording' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.circle_live_room_participants_v1 WHERE room_id = p_room_id AND left_at IS NULL) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.circle_live_room_participants_v1
    WHERE room_id = p_room_id AND left_at IS NULL AND recording_consent = false
  ) THEN
    RAISE EXCEPTION 'All active participants must consent before recording can start' USING ERRCODE = '42501';
  END IF;

  UPDATE public.circle_live_rooms_v1 SET recording_active = true WHERE id = p_room_id;
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.join_circle_live_room_v1(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_live_room_recording_consent_v1(uuid, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_circle_live_room_recording_v1(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_circle_live_room_v1(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_live_room_recording_consent_v1(uuid, text, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_circle_live_room_recording_v1(uuid, text, uuid) TO service_role;

COMMIT;
