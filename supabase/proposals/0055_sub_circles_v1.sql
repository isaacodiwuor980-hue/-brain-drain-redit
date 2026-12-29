-- Source only: apply during a reviewed migration window, after shared Circles.
-- Step 1 of docs/SUB_CIRCLES_PLAN.md: sub-circles, tags, leaders, timed
-- mute/ban. The president is the Circle steward.

BEGIN;

CREATE TABLE IF NOT EXISTS public.community_sub_circles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 60),
  tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10),
  language text CHECK (language IS NULL OR language ~ '^[a-z]{2,3}$'),
  member_limit integer NOT NULL DEFAULT 100 CHECK (member_limit BETWEEN 50 AND 5000),
  rules text NOT NULL DEFAULT '' CHECK (char_length(rules) <= 2000),
  leader_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS community_sub_circles_name_idx
  ON public.community_sub_circles (community_id, lower(name));
CREATE INDEX IF NOT EXISTS community_sub_circles_leader_idx
  ON public.community_sub_circles (leader_id);

-- One sub-circle per member of a Circle.
CREATE TABLE IF NOT EXISTS public.community_sub_circle_members (
  community_id text NOT NULL,
  user_id uuid NOT NULL,
  sub_circle_id uuid NOT NULL REFERENCES public.community_sub_circles(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  switched_at timestamptz,
  PRIMARY KEY (community_id, user_id),
  FOREIGN KEY (community_id, user_id)
    REFERENCES public.community_members(community_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS community_sub_circle_members_sub_idx
  ON public.community_sub_circle_members (sub_circle_id);

-- A mute stops posting; a ban also removes from the sub-circle. Both expire.
-- Kept per Circle, so leaving or switching does not shake one off.
CREATE TABLE IF NOT EXISTS public.community_sub_circle_restrictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  sub_circle_id uuid NOT NULL REFERENCES public.community_sub_circles(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('mute', 'ban')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS community_sub_circle_restrictions_user_idx
  ON public.community_sub_circle_restrictions (community_id, user_id, expires_at);
CREATE INDEX IF NOT EXISTS community_sub_circle_restrictions_sub_idx
  ON public.community_sub_circle_restrictions (sub_circle_id);

ALTER TABLE public.community_sub_circles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_sub_circle_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_sub_circle_restrictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.community_sub_circles, public.community_sub_circle_members,
  public.community_sub_circle_restrictions FROM PUBLIC, anon, authenticated, service_role;

-- Active membership role, or NULL.
CREATE OR REPLACE FUNCTION private.circle_role_v1(p_community_id text, p_user uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT role FROM public.community_members
   WHERE community_id = p_community_id AND user_id = p_user AND membership_status = 'active'
$fn$;

CREATE OR REPLACE FUNCTION public.create_sub_circle_v1(
  p_community_id text, p_actor_id uuid, p_name text, p_tags text[], p_language text, p_member_limit integer
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_id uuid;
BEGIN
  IF private.circle_role_v1(p_community_id, p_actor_id) IS DISTINCT FROM 'steward' THEN
    RAISE EXCEPTION 'president only' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.community_members
       WHERE community_id = p_community_id AND membership_status = 'active') < 500 THEN
    RAISE EXCEPTION 'sub-circles start at 500 members' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.community_sub_circles (community_id, name, tags, language, member_limit)
  VALUES (p_community_id, btrim(p_name), COALESCE(p_tags, '{}'), p_language, COALESCE(p_member_limit, 100))
  RETURNING id INTO v_id;
  RETURN v_id;
END $fn$;

CREATE OR REPLACE FUNCTION public.set_sub_circle_leader_v1(
  p_community_id text, p_sub_circle_id uuid, p_actor_id uuid, p_leader_id uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF private.circle_role_v1(p_community_id, p_actor_id) IS DISTINCT FROM 'steward' THEN
    RAISE EXCEPTION 'president only' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.community_sub_circle_members
       WHERE community_id = p_community_id AND sub_circle_id = p_sub_circle_id AND user_id = p_leader_id)
     OR private.circle_role_v1(p_community_id, p_leader_id) IS NULL THEN
    RAISE EXCEPTION 'the leader must be a member of the sub-circle' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.community_sub_circles SET leader_id = p_leader_id
   WHERE id = p_sub_circle_id AND community_id = p_community_id;
  RETURN true;
END $fn$;

-- NULL sub-circle means "place me": language match first, then the emptiest.
CREATE OR REPLACE FUNCTION public.join_sub_circle_v1(
  p_community_id text, p_actor_id uuid, p_sub_circle_id uuid, p_language text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_current public.community_sub_circle_members%ROWTYPE;
  v_target uuid;
BEGIN
  IF private.circle_role_v1(p_community_id, p_actor_id) IS NULL THEN
    RAISE EXCEPTION 'join the Circle first' USING ERRCODE = '42501';
  END IF;
  -- One placement at a time per Circle, so a limit cannot be overfilled.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_community_id, 11));
  SELECT * INTO v_current FROM public.community_sub_circle_members
   WHERE community_id = p_community_id AND user_id = p_actor_id;

  IF p_sub_circle_id IS NULL THEN
    IF v_current.sub_circle_id IS NOT NULL THEN
      RETURN v_current.sub_circle_id;
    END IF;
  ELSIF v_current.sub_circle_id = p_sub_circle_id THEN
    RETURN p_sub_circle_id;
  ELSIF v_current.switched_at > now() - interval '30 days' THEN
    RAISE EXCEPTION 'one switch a month' USING ERRCODE = '54000';
  END IF;

  SELECT s.id INTO v_target
    FROM public.community_sub_circles s
   WHERE s.community_id = p_community_id
     AND (p_sub_circle_id IS NULL OR s.id = p_sub_circle_id)
     AND (SELECT count(*) FROM public.community_sub_circle_members m WHERE m.sub_circle_id = s.id) < s.member_limit
     AND NOT EXISTS (SELECT 1 FROM public.community_sub_circle_restrictions r
                      WHERE r.sub_circle_id = s.id AND r.user_id = p_actor_id
                        AND r.kind = 'ban' AND r.expires_at > now())
   ORDER BY (p_language IS NOT NULL AND s.language = p_language) DESC,
            (SELECT count(*) FROM public.community_sub_circle_members m WHERE m.sub_circle_id = s.id),
            s.created_at, s.id
   LIMIT 1;
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'no sub-circle with space' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.community_sub_circle_members (community_id, user_id, sub_circle_id)
  VALUES (p_community_id, p_actor_id, v_target)
  ON CONFLICT (community_id, user_id) DO UPDATE
    SET sub_circle_id = EXCLUDED.sub_circle_id, joined_at = now(), switched_at = now();
  -- Leadership does not follow a member who moves.
  UPDATE public.community_sub_circles SET leader_id = NULL
   WHERE community_id = p_community_id AND leader_id = p_actor_id AND id <> v_target;
  RETURN v_target;
END $fn$;

CREATE OR REPLACE FUNCTION public.restrict_sub_circle_member_v1(
  p_community_id text, p_sub_circle_id uuid, p_actor_id uuid, p_user_id uuid,
  p_kind text, p_days integer, p_reason text
) RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_actor_role text := private.circle_role_v1(p_community_id, p_actor_id);
  v_leader uuid;
  v_until timestamptz;
BEGIN
  SELECT leader_id INTO v_leader FROM public.community_sub_circles
   WHERE id = p_sub_circle_id AND community_id = p_community_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sub-circle not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_actor_role IS NULL OR (v_actor_role <> 'steward' AND v_leader IS DISTINCT FROM p_actor_id) THEN
    RAISE EXCEPTION 'leader or president only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = p_actor_id OR private.circle_role_v1(p_community_id, p_user_id) IN ('steward', 'curator') THEN
    RAISE EXCEPTION 'this member cannot be restricted' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('mute', 'ban') OR p_days NOT IN (1, 3) THEN
    RAISE EXCEPTION 'a restriction lasts 1 or 3 days' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.community_sub_circle_members
       WHERE community_id = p_community_id AND sub_circle_id = p_sub_circle_id AND user_id = p_user_id) THEN
    RAISE EXCEPTION 'not a member of this sub-circle' USING ERRCODE = 'P0002';
  END IF;
  v_until := now() + pg_catalog.make_interval(days => p_days);
  INSERT INTO public.community_sub_circle_restrictions
    (community_id, sub_circle_id, user_id, kind, reason, created_by, expires_at)
  VALUES (p_community_id, p_sub_circle_id, p_user_id, p_kind, btrim(p_reason), p_actor_id, v_until);
  IF p_kind = 'ban' THEN
    DELETE FROM public.community_sub_circle_members
     WHERE community_id = p_community_id AND user_id = p_user_id;
    UPDATE public.community_sub_circles SET leader_id = NULL
     WHERE id = p_sub_circle_id AND leader_id = p_user_id;
  END IF;
  RETURN v_until;
END $fn$;

CREATE OR REPLACE FUNCTION public.list_sub_circles_v1(p_community_id text, p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF private.circle_role_v1(p_community_id, p_actor_id) IS NULL THEN
    RAISE EXCEPTION 'join the Circle first' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'tags', s.tags, 'language', s.language,
      'rules', s.rules, 'memberLimit', s.member_limit, 'leaderId', s.leader_id,
      'memberCount', (SELECT count(*) FROM public.community_sub_circle_members m WHERE m.sub_circle_id = s.id),
      'joined', EXISTS (SELECT 1 FROM public.community_sub_circle_members m
                         WHERE m.sub_circle_id = s.id AND m.user_id = p_actor_id)
    ) ORDER BY s.name), '[]'::jsonb)
    FROM public.community_sub_circles s WHERE s.community_id = p_community_id);
END $fn$;

-- A live mute or ban stops the member posting or commenting in that Circle.
CREATE OR REPLACE FUNCTION private.enforce_sub_circle_restriction_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_community text;
BEGIN
  IF TG_TABLE_NAME = 'posts' THEN
    v_community := NEW.community_id;
  ELSE
    SELECT community_id INTO v_community FROM public.posts WHERE id = NEW.post_id;
  END IF;
  IF v_community IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.community_sub_circle_restrictions r
     WHERE r.community_id = v_community AND r.user_id = NEW.user_id AND r.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'you are muted in this Circle for now' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS posts_sub_circle_restriction_v1 ON public.posts;
CREATE TRIGGER posts_sub_circle_restriction_v1 BEFORE INSERT ON public.posts
  FOR EACH ROW EXECUTE FUNCTION private.enforce_sub_circle_restriction_v1();
DROP TRIGGER IF EXISTS comments_sub_circle_restriction_v1 ON public.comments;
CREATE TRIGGER comments_sub_circle_restriction_v1 BEFORE INSERT ON public.comments
  FOR EACH ROW EXECUTE FUNCTION private.enforce_sub_circle_restriction_v1();

REVOKE ALL ON FUNCTION private.circle_role_v1(text, uuid), private.enforce_sub_circle_restriction_v1()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_sub_circle_v1(text, uuid, text, text[], text, integer),
  public.set_sub_circle_leader_v1(text, uuid, uuid, uuid),
  public.join_sub_circle_v1(text, uuid, uuid, text),
  public.restrict_sub_circle_member_v1(text, uuid, uuid, uuid, text, integer, text),
  public.list_sub_circles_v1(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sub_circle_v1(text, uuid, text, text[], text, integer),
  public.set_sub_circle_leader_v1(text, uuid, uuid, uuid),
  public.join_sub_circle_v1(text, uuid, uuid, text),
  public.restrict_sub_circle_member_v1(text, uuid, uuid, uuid, text, integer, text),
  public.list_sub_circles_v1(text, uuid) TO service_role;

COMMIT;
