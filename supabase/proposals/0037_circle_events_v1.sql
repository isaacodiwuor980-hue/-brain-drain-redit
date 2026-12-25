-- PROPOSAL ONLY: Circle events and RSVPs (W1 / Circle Admin Plan Phase 6).
-- Do not apply to connected Supabase projects without backup/restore and two-account acceptance.
BEGIN;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_community_events_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.community_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
  location text NOT NULL DEFAULT '' CHECK (length(location) <= 200),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (ends_at > starts_at),
  CHECK (ends_at <= starts_at + interval '7 days'),
  CHECK ((status = 'scheduled' AND cancelled_at IS NULL) OR (status = 'cancelled' AND cancelled_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS community_events_request_v1
  ON public.community_events (community_id, created_by, request_id)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_events_circle_start_v1
  ON public.community_events (community_id, starts_at ASC, created_at DESC);
CREATE INDEX IF NOT EXISTS community_events_circle_status_start_v1
  ON public.community_events (community_id, status, starts_at ASC);
CREATE INDEX IF NOT EXISTS community_events_created_by_v1
  ON public.community_events (created_by)
  WHERE created_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.community_event_rsvps (
  event_id uuid NOT NULL REFERENCES public.community_events(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('going','interested')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id,user_id)
);
CREATE INDEX IF NOT EXISTS community_event_rsvps_event_status_v1
  ON public.community_event_rsvps (event_id,status);
CREATE INDEX IF NOT EXISTS community_event_rsvps_user_v1
  ON public.community_event_rsvps (user_id,event_id);

CREATE TABLE IF NOT EXISTS public.community_event_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  event_id uuid REFERENCES public.community_events(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('event_created','event_updated','event_cancelled','rsvp_changed')),
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS community_event_audit_request_v1
  ON public.community_event_audit (community_id,actor_id,request_id)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_event_audit_circle_created_v1
  ON public.community_event_audit (community_id,created_at DESC);
CREATE INDEX IF NOT EXISTS community_event_audit_event_created_v1
  ON public.community_event_audit (event_id,created_at DESC)
  WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_event_audit_actor_v1
  ON public.community_event_audit (actor_id)
  WHERE actor_id IS NOT NULL;

ALTER TABLE public.community_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_event_rsvps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_event_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON TABLE public.community_event_rsvps FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON TABLE public.community_event_audit FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.create_community_event_v1(
  p_community_id text,
  p_actor_id uuid,
  p_title text,
  p_description text,
  p_location text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS TABLE (
  event_id uuid,
  title text,
  description text,
  location text,
  starts_at timestamptz,
  ends_at timestamptz,
  status text,
  created_by uuid,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public,auth
AS $create_event$
DECLARE
  v_event public.community_events%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 3 AND 120
     OR p_description IS NULL OR length(p_description) > 3000
     OR p_location IS NULL OR length(p_location) > 200
     OR p_starts_at IS NULL OR p_ends_at IS NULL
     OR p_starts_at < now() - interval '5 minutes'
     OR p_starts_at > now() + interval '2 years'
     OR p_ends_at <= p_starts_at
     OR p_ends_at > p_starts_at + interval '7 days'
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle event' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_communities_v1' AND flags.enabled=true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_community_events_v1' AND flags.enabled=true) THEN
    RAISE EXCEPTION 'Circle events are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities
  WHERE id=p_community_id AND is_active=true
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members AS membership
    WHERE membership.community_id=p_community_id
      AND membership.user_id=p_actor_id
      AND membership.membership_status='active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS ban
        WHERE ban.community_id=p_community_id AND ban.user_id=p_actor_id
          AND ban.revoked_at IS NULL AND (ban.expires_at IS NULL OR ban.expires_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_event
  FROM public.community_events AS event
  WHERE event.community_id=p_community_id
    AND event.created_by=p_actor_id
    AND event.request_id=p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_event.request_fingerprint <> p_request_fingerprint THEN
      RAISE EXCEPTION 'Circle event idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_event.id,v_event.title,v_event.description,v_event.location,
      v_event.starts_at,v_event.ends_at,v_event.status,v_event.created_by,
      v_event.created_at,v_event.updated_at;
    RETURN;
  END IF;

  INSERT INTO public.community_events (
    community_id,title,description,location,starts_at,ends_at,created_by,
    request_id,request_fingerprint
  )
  VALUES (
    p_community_id,btrim(p_title),p_description,btrim(p_location),p_starts_at,p_ends_at,
    p_actor_id,p_request_id,p_request_fingerprint
  )
  RETURNING * INTO v_event;

  INSERT INTO public.community_event_audit (
    community_id,event_id,actor_id,action,request_id,request_fingerprint,metadata
  )
  VALUES (
    p_community_id,v_event.id,p_actor_id,'event_created',p_request_id,
    p_request_fingerprint,jsonb_build_object('title',v_event.title,'starts_at',v_event.starts_at)
  );

  RETURN QUERY SELECT v_event.id,v_event.title,v_event.description,v_event.location,
    v_event.starts_at,v_event.ends_at,v_event.status,v_event.created_by,
    v_event.created_at,v_event.updated_at;
END;
$create_event$;

CREATE OR REPLACE FUNCTION public.list_community_events_v1(
  p_community_id text,
  p_actor_id uuid,
  p_include_past boolean DEFAULT false,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  event_id uuid,
  community_id text,
  title text,
  description text,
  location text,
  starts_at timestamptz,
  ends_at timestamptz,
  status text,
  created_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  going_count integer,
  interested_count integer,
  viewer_rsvp text,
  viewer_can_manage boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog,public,auth
AS $list_events$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle event query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_communities_v1' AND flags.enabled=true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_community_events_v1' AND flags.enabled=true) THEN
    RAISE EXCEPTION 'Circle events are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members AS membership
    WHERE membership.community_id=p_community_id
      AND membership.user_id=p_actor_id
      AND membership.membership_status='active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS ban
        WHERE ban.community_id=p_community_id AND ban.user_id=p_actor_id
          AND ban.revoked_at IS NULL AND (ban.expires_at IS NULL OR ban.expires_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT event.id,event.community_id,event.title,event.description,event.location,
    event.starts_at,event.ends_at,event.status,event.created_by,event.created_at,event.updated_at,
    (SELECT count(*)::integer FROM public.community_event_rsvps AS rsvp
      WHERE rsvp.event_id=event.id AND rsvp.status='going'),
    (SELECT count(*)::integer FROM public.community_event_rsvps AS rsvp
      WHERE rsvp.event_id=event.id AND rsvp.status='interested'),
    (SELECT rsvp.status FROM public.community_event_rsvps AS rsvp
      WHERE rsvp.event_id=event.id AND rsvp.user_id=p_actor_id),
    (coalesce(event.created_by=p_actor_id,false)
      OR coalesce(public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation'),false))
  FROM public.community_events AS event
  WHERE event.community_id=p_community_id
    AND (coalesce(p_include_past,false) OR event.starts_at >= now())
  ORDER BY (event.starts_at < now()) ASC,event.starts_at ASC,event.created_at DESC
  LIMIT LEAST(GREATEST(coalesce(p_limit,50),1),50);
END;
$list_events$;

CREATE OR REPLACE FUNCTION public.update_community_event_v1(
  p_community_id text,
  p_actor_id uuid,
  p_event_id uuid,
  p_title text,
  p_description text,
  p_location text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public,auth
AS $update_event$
DECLARE
  v_event public.community_events%ROWTYPE;
  v_existing public.community_event_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_event_id IS NULL OR p_request_id IS NULL
     OR p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 3 AND 120
     OR p_description IS NULL OR length(p_description)>3000
     OR p_location IS NULL OR length(p_location)>200
     OR p_starts_at IS NULL OR p_ends_at IS NULL
     OR p_starts_at < now()-interval '5 minutes'
     OR p_starts_at > now()+interval '2 years'
     OR p_ends_at <= p_starts_at
     OR p_ends_at > p_starts_at+interval '7 days'
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle event update' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_communities_v1' AND flags.enabled=true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_community_events_v1' AND flags.enabled=true) THEN
    RAISE EXCEPTION 'Circle events are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities WHERE id=p_community_id AND is_active=true FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO v_existing FROM public.community_event_audit
  WHERE community_id=p_community_id AND actor_id=p_actor_id AND request_id=p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action='event_updated' AND v_existing.event_id=p_event_id
       AND v_existing.request_fingerprint=p_request_fingerprint THEN RETURN true; END IF;
    RAISE EXCEPTION 'Circle event request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_event FROM public.community_events
  WHERE id=p_event_id AND community_id=p_community_id
  FOR UPDATE;
  IF NOT FOUND OR v_event.status <> 'scheduled' THEN RETURN false; END IF;

  IF v_event.created_by IS DISTINCT FROM p_actor_id
     AND NOT coalesce(public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation'),false) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id=p_community_id AND user_id=p_actor_id AND membership_status='active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS ban
        WHERE ban.community_id=p_community_id AND ban.user_id=p_actor_id
          AND ban.revoked_at IS NULL AND (ban.expires_at IS NULL OR ban.expires_at > now())
      )
  ) THEN RETURN false; END IF;

  UPDATE public.community_events
  SET title=btrim(p_title),description=p_description,location=btrim(p_location),
      starts_at=p_starts_at,ends_at=p_ends_at,updated_at=now()
  WHERE id=p_event_id;

  INSERT INTO public.community_event_audit (
    community_id,event_id,actor_id,action,request_id,request_fingerprint,metadata
  )
  VALUES (
    p_community_id,p_event_id,p_actor_id,'event_updated',p_request_id,p_request_fingerprint,
    jsonb_build_object('title',btrim(p_title),'starts_at',p_starts_at)
  );
  RETURN true;
END;
$update_event$;

CREATE OR REPLACE FUNCTION public.cancel_community_event_v1(
  p_community_id text,
  p_actor_id uuid,
  p_event_id uuid,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public,auth
AS $cancel_event$
DECLARE
  v_event public.community_events%ROWTYPE;
  v_existing public.community_event_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_event_id IS NULL OR p_request_id IS NULL
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle event cancellation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_communities_v1' AND flags.enabled=true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_community_events_v1' AND flags.enabled=true) THEN
    RAISE EXCEPTION 'Circle events are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities WHERE id=p_community_id AND is_active=true FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO v_existing FROM public.community_event_audit
  WHERE community_id=p_community_id AND actor_id=p_actor_id AND request_id=p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action='event_cancelled' AND v_existing.event_id=p_event_id
       AND v_existing.request_fingerprint=p_request_fingerprint THEN RETURN true; END IF;
    RAISE EXCEPTION 'Circle event request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_event FROM public.community_events
  WHERE id=p_event_id AND community_id=p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id=p_community_id AND user_id=p_actor_id AND membership_status='active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS ban
        WHERE ban.community_id=p_community_id AND ban.user_id=p_actor_id
          AND ban.revoked_at IS NULL AND (ban.expires_at IS NULL OR ban.expires_at > now())
      )
  ) THEN RETURN false; END IF;
  IF v_event.created_by IS DISTINCT FROM p_actor_id
     AND NOT coalesce(public.can_manage_community_members_v1(p_community_id,p_actor_id,'content_moderation'),false) THEN
    RETURN false;
  END IF;
  IF v_event.status='cancelled' THEN RETURN true; END IF;

  UPDATE public.community_events
  SET status='cancelled',cancelled_at=now(),updated_at=now()
  WHERE id=p_event_id;

  INSERT INTO public.community_event_audit (
    community_id,event_id,actor_id,action,request_id,request_fingerprint,metadata
  )
  VALUES (
    p_community_id,p_event_id,p_actor_id,'event_cancelled',p_request_id,p_request_fingerprint,'{}'::jsonb
  );
  RETURN true;
END;
$cancel_event$;

CREATE OR REPLACE FUNCTION public.set_community_event_rsvp_v1(
  p_community_id text,
  p_actor_id uuid,
  p_event_id uuid,
  p_status text,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog,public,auth
AS $set_rsvp$
DECLARE
  v_event public.community_events%ROWTYPE;
  v_existing public.community_event_audit%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_event_id IS NULL OR p_request_id IS NULL
     OR p_status IS NULL OR p_status NOT IN ('going','interested','not_going')
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle event RSVP' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_communities_v1' AND flags.enabled=true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags AS flags WHERE flags.name='shared_community_events_v1' AND flags.enabled=true) THEN
    RAISE EXCEPTION 'Circle events are disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities WHERE id=p_community_id AND is_active=true FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id=p_community_id AND user_id=p_actor_id AND membership_status='active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS ban
        WHERE ban.community_id=p_community_id AND ban.user_id=p_actor_id
          AND ban.revoked_at IS NULL AND (ban.expires_at IS NULL OR ban.expires_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing FROM public.community_event_audit
  WHERE community_id=p_community_id AND actor_id=p_actor_id AND request_id=p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.action='rsvp_changed' AND v_existing.event_id=p_event_id
       AND v_existing.request_fingerprint=p_request_fingerprint THEN
      RETURN coalesce(v_existing.metadata->>'status','not_going');
    END IF;
    RAISE EXCEPTION 'Circle event request ID reused with different input' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_event FROM public.community_events
  WHERE id=p_event_id AND community_id=p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_event.status <> 'scheduled' OR v_event.starts_at <= now() THEN RETURN 'closed'; END IF;

  IF p_status='not_going' THEN
    DELETE FROM public.community_event_rsvps
    WHERE event_id=p_event_id AND user_id=p_actor_id;
  ELSE
    INSERT INTO public.community_event_rsvps(event_id,user_id,status)
    VALUES (p_event_id,p_actor_id,p_status)
    ON CONFLICT (event_id,user_id)
    DO UPDATE SET status=EXCLUDED.status,updated_at=now();
  END IF;

  INSERT INTO public.community_event_audit (
    community_id,event_id,actor_id,action,request_id,request_fingerprint,metadata
  )
  VALUES (
    p_community_id,p_event_id,p_actor_id,'rsvp_changed',p_request_id,p_request_fingerprint,
    jsonb_build_object('status',p_status)
  );
  RETURN p_status;
END;
$set_rsvp$;

REVOKE ALL ON FUNCTION public.create_community_event_v1(text,uuid,text,text,text,timestamptz,timestamptz,uuid,text)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_community_events_v1(text,uuid,boolean,integer)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.update_community_event_v1(text,uuid,uuid,text,text,text,timestamptz,timestamptz,uuid,text)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cancel_community_event_v1(text,uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.set_community_event_rsvp_v1(text,uuid,uuid,text,uuid,text)
  FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION public.create_community_event_v1(text,uuid,text,text,text,timestamptz,timestamptz,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_community_events_v1(text,uuid,boolean,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_community_event_v1(text,uuid,uuid,text,text,text,timestamptz,timestamptz,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_community_event_v1(text,uuid,uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_community_event_rsvp_v1(text,uuid,uuid,text,uuid,text) TO service_role;

COMMIT;
