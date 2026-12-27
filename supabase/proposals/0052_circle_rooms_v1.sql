-- PROPOSAL ONLY — DO NOT APPLY UNREVIEWED.
-- Rooms inside large Circles. Active members are placed in the emptiest room
-- with space; existing members are never reshuffled. Server-only access.
-- Rules mirrored from lib/circle-rooms.ts.

CREATE TABLE IF NOT EXISTS public.community_rooms_v1 (
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  room_no integer NOT NULL CHECK (room_no > 0),
  member_limit integer NOT NULL DEFAULT 500 CHECK (member_limit BETWEEN 100 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, room_no)
);

CREATE TABLE IF NOT EXISTS public.community_room_members_v1 (
  community_id text NOT NULL,
  user_id uuid NOT NULL,
  room_no integer NOT NULL,
  is_leader boolean NOT NULL DEFAULT false,
  PRIMARY KEY (community_id, user_id),
  FOREIGN KEY (community_id, room_no)
    REFERENCES public.community_rooms_v1(community_id, room_no) ON DELETE CASCADE,
  FOREIGN KEY (community_id, user_id)
    REFERENCES public.community_members(community_id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS community_room_members_v1_room_idx
  ON public.community_room_members_v1 (community_id, room_no);

ALTER TABLE public.community_rooms_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_room_members_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_rooms_v1, public.community_room_members_v1 FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.community_rooms_v1, public.community_room_members_v1 TO service_role;

CREATE OR REPLACE FUNCTION public.place_member_in_room_v1(p_community_id text, p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  chosen integer;
BEGIN
  -- One placement at a time per Circle, so two joins cannot overfill a room.
  PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_user_id AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'active membership required' USING ERRCODE = '42501';
  END IF;

  SELECT room_no INTO chosen FROM public.community_room_members_v1
  WHERE community_id = p_community_id AND user_id = p_user_id;
  IF FOUND THEN RETURN chosen; END IF;

  SELECT r.room_no INTO chosen
  FROM public.community_rooms_v1 r
  LEFT JOIN public.community_room_members_v1 m USING (community_id, room_no)
  WHERE r.community_id = p_community_id
  GROUP BY r.room_no, r.member_limit
  HAVING count(m.user_id) < r.member_limit
  ORDER BY count(m.user_id), r.room_no
  LIMIT 1;

  IF chosen IS NULL THEN
    INSERT INTO public.community_rooms_v1 (community_id, room_no)
    SELECT p_community_id, coalesce(max(room_no), 0) + 1
    FROM public.community_rooms_v1 WHERE community_id = p_community_id
    RETURNING room_no INTO chosen;
  END IF;

  INSERT INTO public.community_room_members_v1 (community_id, user_id, room_no)
  VALUES (p_community_id, p_user_id, chosen);
  RETURN chosen;
END;
$$;

REVOKE ALL ON FUNCTION public.place_member_in_room_v1(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_member_in_room_v1(text, uuid) TO service_role;
