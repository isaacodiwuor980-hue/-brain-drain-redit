-- PROPOSAL ONLY — DO NOT APPLY UNREVIEWED.
-- Phase 2 Circle Parity: Member warnings/mutes/suspensions, appeals, content
-- reports, Circle-scoped moderation queues, and review-only Admin Assist rules.
-- Fails closed: all tables revoke client privileges, all RPCs execute as
-- SECURITY DEFINER under service_role only, and every write requires both
-- shared_communities_v1 and shared_community_moderation_queue_v1 enabled.

INSERT INTO public.server_feature_flags (name, enabled)
VALUES ('shared_community_moderation_queue_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.community_member_enforcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  enforcement_type text NOT NULL CHECK (enforcement_type IN ('warning', 'mute', 'suspension')),
  reason_code text NOT NULL CHECK (reason_code IN ('spam', 'harassment', 'safety', 'off_topic', 'repeated_disruption', 'other')),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  rule_id uuid,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  appeal_status text NOT NULL DEFAULT 'none' CHECK (appeal_status IN ('none', 'submitted', 'upheld', 'overturned')),
  appeal_note text CHECK (appeal_note IS NULL OR length(appeal_note) <= 1000),
  appealed_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_member_enforcements_req_uidx
  ON public.community_member_enforcements (community_id, created_by, request_id);
CREATE INDEX IF NOT EXISTS community_member_enforcements_user_idx
  ON public.community_member_enforcements (community_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS community_member_enforcements_active_idx
  ON public.community_member_enforcements (community_id, user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.community_content_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id text NOT NULL CHECK (length(btrim(target_id)) BETWEEN 1 AND 128),
  reporter_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason_code text NOT NULL CHECK (reason_code IN ('spam', 'harassment', 'safety', 'off_topic', 'repeated_disruption', 'other')),
  details text NOT NULL DEFAULT '' CHECK (length(details) <= 1000),
  rule_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'removed', 'dismissed', 'escalated')),
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  policy_version text NOT NULL DEFAULT 'v1',
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, target_type, target_id, reporter_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_content_reports_req_uidx
  ON public.community_content_reports (community_id, reporter_id, request_id)
  WHERE reporter_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_content_reports_queue_idx
  ON public.community_content_reports (community_id, status, created_at ASC);

CREATE TABLE IF NOT EXISTS public.community_moderation_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  report_id uuid REFERENCES public.community_content_reports(id) ON DELETE SET NULL,
  enforcement_id uuid REFERENCES public.community_member_enforcements(id) ON DELETE SET NULL,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment', 'member')),
  target_id text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('warning', 'mute', 'suspension', 'revoked', 'appeal_submitted', 'appeal_upheld', 'appeal_overturned', 'removed', 'dismissed', 'escalated')),
  reason_code text NOT NULL,
  rule_id uuid,
  policy_version text NOT NULL DEFAULT 'v1',
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  automation_rule_id text,
  prior_state text NOT NULL,
  new_state text NOT NULL,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_moderation_decisions_req_uidx
  ON public.community_moderation_decisions (community_id, actor_id, request_id, decision)
  WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_moderation_decisions_hist_idx
  ON public.community_moderation_decisions (community_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.community_admin_assist_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  rule_name text NOT NULL CHECK (length(btrim(rule_name)) BETWEEN 3 AND 80),
  rule_kind text NOT NULL CHECK (rule_kind IN ('account_age_days', 'max_links', 'blocked_keyword', 'velocity_limit', 'profile_incomplete', 'manual_keyword_alert')),
  threshold_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  action_mode text NOT NULL DEFAULT 'review_only' CHECK (action_mode IN ('review_only', 'hold_queue')),
  enabled boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, rule_name)
);

REVOKE ALL ON TABLE public.community_member_enforcements FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_content_reports FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_moderation_decisions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_admin_assist_rules FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.community_member_enforcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_content_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_moderation_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_admin_assist_rules ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_community_member_muted_or_suspended_v1(
  p_community_id text,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public.community_member_enforcements AS e
    WHERE e.community_id = p_community_id
      AND e.user_id = p_user_id
      AND e.enforcement_type IN ('mute', 'suspension')
      AND e.revoked_at IS NULL
      AND (e.expires_at IS NULL OR e.expires_at > now())
  );
$fn$;

REVOKE ALL ON FUNCTION public.is_community_member_muted_or_suspended_v1(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_community_member_muted_or_suspended_v1(text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_community_member_enforcement_v1(
  p_community_id text,
  p_actor_id uuid,
  p_target_user_id uuid,
  p_enforcement_type text,
  p_reason_code text,
  p_notes text,
  p_expires_at timestamptz,
  p_rule_id uuid,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS TABLE (
  enforcement_id uuid,
  enforcement_type text,
  expires_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_existing public.community_member_enforcements%ROWTYPE;
  v_created public.community_member_enforcements%ROWTYPE;
  v_target_role text;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_target_user_id IS NULL OR p_request_id IS NULL
     OR p_actor_id = p_target_user_id
     OR p_enforcement_type NOT IN ('warning', 'mute', 'suspension')
     OR p_reason_code NOT IN ('spam', 'harassment', 'safety', 'off_topic', 'repeated_disruption', 'other')
     OR length(coalesce(p_notes, '')) > 1000
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$'
     OR (p_enforcement_type IN ('mute', 'suspension') AND (p_expires_at IS NULL OR p_expires_at <= now() OR p_expires_at > now() + interval '90 days')) THEN
    RAISE EXCEPTION 'Invalid Circle member enforcement' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.communities WHERE id = p_community_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Content moderation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_target_role
  FROM public.community_members
  WHERE community_id = p_community_id AND user_id = p_target_user_id AND membership_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target is not an active Circle member' USING ERRCODE = 'P0002';
  END IF;
  IF v_target_role = 'steward' THEN
    RAISE EXCEPTION 'Steward cannot be enforced via moderator actions' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.community_member_enforcements
  WHERE community_id = p_community_id AND created_by = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_fingerprint <> p_request_fingerprint THEN
      RAISE EXCEPTION 'Enforcement idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.enforcement_type, v_existing.expires_at, v_existing.created_at;
    RETURN;
  END IF;

  INSERT INTO public.community_member_enforcements (
    community_id, user_id, enforcement_type, reason_code, notes, rule_id,
    created_by, request_id, request_fingerprint, expires_at
  )
  VALUES (
    p_community_id, p_target_user_id, p_enforcement_type, p_reason_code, coalesce(p_notes, ''), p_rule_id,
    p_actor_id, p_request_id, p_request_fingerprint, CASE WHEN p_enforcement_type = 'warning' THEN NULL ELSE p_expires_at END
  )
  RETURNING * INTO v_created;

  INSERT INTO public.community_moderation_decisions (
    community_id, enforcement_id, target_type, target_id, decision, reason_code,
    rule_id, actor_id, prior_state, new_state, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, v_created.id, 'member', p_target_user_id::text, p_enforcement_type, p_reason_code,
    p_rule_id, p_actor_id, 'active', p_enforcement_type, p_request_id, p_request_fingerprint
  );

  RETURN QUERY SELECT v_created.id, v_created.enforcement_type, v_created.expires_at, v_created.created_at;
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_community_member_enforcement_v1(text, uuid, uuid, text, text, text, timestamptz, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_community_member_enforcement_v1(text, uuid, uuid, text, text, text, timestamptz, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_community_member_enforcement_v1(
  p_community_id text,
  p_actor_id uuid,
  p_enforcement_id uuid,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_row public.community_member_enforcements%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_enforcement_id IS NULL OR p_request_id IS NULL
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid enforcement revocation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Content moderation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.community_member_enforcements
  WHERE id = p_enforcement_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_row.revoked_at IS NULL THEN
    UPDATE public.community_member_enforcements
    SET revoked_at = now(), revoked_by = p_actor_id
    WHERE id = p_enforcement_id;

    INSERT INTO public.community_moderation_decisions (
      community_id, enforcement_id, target_type, target_id, decision, reason_code,
      actor_id, prior_state, new_state, request_id, request_fingerprint
    )
    VALUES (
      p_community_id, p_enforcement_id, 'member', v_row.user_id::text, 'revoked', v_row.reason_code,
      p_actor_id, v_row.enforcement_type, 'revoked', p_request_id, p_request_fingerprint
    );
  END IF;
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.revoke_community_member_enforcement_v1(text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_community_member_enforcement_v1(text, uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_community_enforcement_appeal_v1(
  p_community_id text,
  p_actor_id uuid,
  p_enforcement_id uuid,
  p_appeal_note text,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_row public.community_member_enforcements%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_enforcement_id IS NULL OR p_request_id IS NULL
     OR length(btrim(coalesce(p_appeal_note, ''))) NOT BETWEEN 5 AND 1000
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid appeal' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.community_member_enforcements
  WHERE id = p_enforcement_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND OR v_row.user_id <> p_actor_id THEN
    RAISE EXCEPTION 'Enforcement not found for account' USING ERRCODE = '42501';
  END IF;
  IF v_row.appeal_status <> 'none' THEN
    RETURN v_row.appeal_status = 'submitted';
  END IF;

  UPDATE public.community_member_enforcements
  SET appeal_status = 'submitted', appeal_note = btrim(p_appeal_note), appealed_at = now()
  WHERE id = p_enforcement_id;

  INSERT INTO public.community_moderation_decisions (
    community_id, enforcement_id, target_type, target_id, decision, reason_code,
    actor_id, prior_state, new_state, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_enforcement_id, 'member', p_actor_id::text, 'appeal_submitted', v_row.reason_code,
    p_actor_id, 'none', 'submitted', p_request_id, p_request_fingerprint
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_community_enforcement_appeal_v1(text, uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_community_enforcement_appeal_v1(text, uuid, uuid, text, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_community_enforcement_appeal_v1(
  p_community_id text,
  p_actor_id uuid,
  p_enforcement_id uuid,
  p_outcome text,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_row public.community_member_enforcements%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_enforcement_id IS NULL OR p_request_id IS NULL
     OR p_outcome NOT IN ('upheld', 'overturned')
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid appeal decision' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Content moderation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.community_member_enforcements
  WHERE id = p_enforcement_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND OR v_row.appeal_status <> 'submitted' THEN
    RETURN false;
  END IF;

  UPDATE public.community_member_enforcements
  SET appeal_status = p_outcome,
      reviewed_at = now(),
      reviewed_by = p_actor_id,
      revoked_at = CASE WHEN p_outcome = 'overturned' AND revoked_at IS NULL THEN now() ELSE revoked_at END,
      revoked_by = CASE WHEN p_outcome = 'overturned' AND revoked_by IS NULL THEN p_actor_id ELSE revoked_by END
  WHERE id = p_enforcement_id;

  INSERT INTO public.community_moderation_decisions (
    community_id, enforcement_id, target_type, target_id, decision, reason_code,
    actor_id, prior_state, new_state, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_enforcement_id, 'member', v_row.user_id::text,
    CASE WHEN p_outcome = 'overturned' THEN 'appeal_overturned' ELSE 'appeal_upheld' END,
    v_row.reason_code, p_actor_id, 'submitted', p_outcome, p_request_id, p_request_fingerprint
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.resolve_community_enforcement_appeal_v1(text, uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_community_enforcement_appeal_v1(text, uuid, uuid, text, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_community_content_report_v1(
  p_community_id text,
  p_actor_id uuid,
  p_target_type text,
  p_target_id text,
  p_reason_code text,
  p_details text,
  p_rule_id uuid,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS TABLE (
  report_id uuid,
  status text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_existing public.community_content_reports%ROWTYPE;
  v_created public.community_content_reports%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_target_type NOT IN ('post', 'comment')
     OR length(btrim(coalesce(p_target_id, ''))) NOT BETWEEN 1 AND 128
     OR p_reason_code NOT IN ('spam', 'harassment', 'safety', 'off_topic', 'repeated_disruption', 'other')
     OR length(coalesce(p_details, '')) > 1000
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle content report' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.community_members AS m
    WHERE m.community_id = p_community_id AND m.user_id = p_actor_id AND m.membership_status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS b
        WHERE b.community_id = p_community_id AND b.user_id = p_actor_id
          AND b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing FROM public.community_content_reports
  WHERE community_id = p_community_id AND reporter_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_fingerprint <> p_request_fingerprint THEN
      RAISE EXCEPTION 'Report idempotency key conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.status, v_existing.created_at;
    RETURN;
  END IF;

  INSERT INTO public.community_content_reports (
    community_id, target_type, target_id, reporter_id, reason_code,
    details, rule_id, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_target_type, btrim(p_target_id), p_actor_id, p_reason_code,
    coalesce(p_details, ''), p_rule_id, p_request_id, p_request_fingerprint
  )
  ON CONFLICT (community_id, target_type, target_id, reporter_id) DO UPDATE
    SET details = EXCLUDED.details
  RETURNING * INTO v_created;

  RETURN QUERY SELECT v_created.id, v_created.status, v_created.created_at;
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_community_content_report_v1(text, uuid, text, text, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_community_content_report_v1(text, uuid, text, text, text, text, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.list_community_moderation_queue_v1(
  p_community_id text,
  p_actor_id uuid,
  p_status text DEFAULT 'open',
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  report_id uuid,
  target_type text,
  target_id text,
  reason_code text,
  details text,
  status text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle queue query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Content moderation capability required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT r.id, r.target_type, r.target_id, r.reason_code, r.details, r.status, r.created_at
  FROM public.community_content_reports AS r
  WHERE r.community_id = p_community_id
    AND (p_status = 'all' OR r.status = coalesce(p_status, 'open'))
  ORDER BY r.created_at ASC
  LIMIT LEAST(GREATEST(coalesce(p_limit, 50), 1), 50);
END;
$fn$;

REVOKE ALL ON FUNCTION public.list_community_moderation_queue_v1(text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_community_moderation_queue_v1(text, uuid, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.decide_community_report_v1(
  p_community_id text,
  p_actor_id uuid,
  p_report_id uuid,
  p_decision text,
  p_decision_note text,
  p_policy_version text,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_report public.community_content_reports%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_report_id IS NULL OR p_request_id IS NULL
     OR p_decision NOT IN ('removed', 'dismissed', 'escalated')
     OR length(coalesce(p_decision_note, '')) > 1000
     OR length(btrim(coalesce(p_policy_version, 'v1'))) NOT BETWEEN 1 AND 32
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid moderation queue decision' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Content moderation capability required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_report FROM public.community_content_reports
  WHERE id = p_report_id AND community_id = p_community_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_report.status <> 'open' THEN
    RETURN v_report.status = p_decision;
  END IF;

  UPDATE public.community_content_reports
  SET status = p_decision, decision_note = p_decision_note, decided_by = p_actor_id,
      decided_at = now(), policy_version = btrim(p_policy_version)
  WHERE id = p_report_id;

  INSERT INTO public.community_moderation_decisions (
    community_id, report_id, target_type, target_id, decision, reason_code,
    rule_id, policy_version, actor_id, prior_state, new_state, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_report_id, v_report.target_type, v_report.target_id, p_decision, v_report.reason_code,
    v_report.rule_id, btrim(p_policy_version), p_actor_id, v_report.status, p_decision, p_request_id, p_request_fingerprint
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.decide_community_report_v1(text, uuid, uuid, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decide_community_report_v1(text, uuid, uuid, text, text, text, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.upsert_community_admin_assist_rule_v1(
  p_community_id text,
  p_actor_id uuid,
  p_rule_name text,
  p_rule_kind text,
  p_threshold_json jsonb,
  p_action_mode text,
  p_enabled boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL
     OR length(btrim(coalesce(p_rule_name, ''))) NOT BETWEEN 3 AND 80
     OR p_rule_kind NOT IN ('account_age_days', 'max_links', 'blocked_keyword', 'velocity_limit', 'profile_incomplete', 'manual_keyword_alert')
     OR p_action_mode NOT IN ('review_only', 'hold_queue') THEN
    RAISE EXCEPTION 'Invalid Admin Assist rule' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_moderation_queue_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle moderation queue is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Content moderation capability required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.community_admin_assist_rules (
    community_id, rule_name, rule_kind, threshold_json, action_mode, enabled, created_by
  )
  VALUES (
    p_community_id, btrim(p_rule_name), p_rule_kind, coalesce(p_threshold_json, '{}'::jsonb), p_action_mode, coalesce(p_enabled, false), p_actor_id
  )
  ON CONFLICT (community_id, rule_name) DO UPDATE
    SET rule_kind = EXCLUDED.rule_kind,
        threshold_json = EXCLUDED.threshold_json,
        action_mode = EXCLUDED.action_mode,
        enabled = EXCLUDED.enabled,
        version = public.community_admin_assist_rules.version + 1,
        updated_at = now()
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.upsert_community_admin_assist_rule_v1(text, uuid, text, text, jsonb, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_community_admin_assist_rule_v1(text, uuid, text, text, jsonb, text, boolean) TO service_role;
