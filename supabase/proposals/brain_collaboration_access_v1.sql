-- Brain Collaboration v1: explicit per-Brain access grants.
--
-- Proposal only. Do NOT apply until the primary schema, migration ledger,
-- backup/restore and two-account authorization path have been reconciled.
-- This intentionally uses brains.id / brain_nodes.id as TEXT, matching the
-- repository's 0001 schema. No existing Brain or node rows are rewritten.
--
-- This first migration slice enables owner-controlled library grants and
-- safe read access. Durable shared branches, commits and change requests are
-- a separate follow-up migration; local IndexedDB branches are not shared.

DO $$
BEGIN
  IF to_regclass('public.brains') IS NULL OR to_regclass('public.brain_nodes') IS NULL THEN
    RAISE EXCEPTION 'Brain collaboration requires public.brains and public.brain_nodes';
  END IF;
  IF to_regclass('public.server_feature_flags') IS NULL THEN
    RAISE EXCEPTION 'Brain collaboration requires public.server_feature_flags';
  END IF;
  IF to_regclass('public.experts') IS NULL THEN
    RAISE EXCEPTION 'Brain collaboration requires the verified public.experts directory';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brains' AND column_name='id' AND data_type='text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brains' AND column_name='author_id' AND data_type='uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brain_nodes' AND column_name='id' AND data_type='text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brain_nodes' AND column_name='brain_id' AND data_type='text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='experts' AND column_name='id' AND data_type='uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='experts' AND column_name='user_id' AND data_type='uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='experts' AND column_name='credential_status'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='experts' AND column_name='is_public' AND data_type='boolean'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='experts' AND column_name='display_name'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='experts' AND column_name='expertise'
  ) THEN
    RAISE EXCEPTION 'Brain collaboration schema preconditions do not match the reviewed Brain and expert directory model';
  END IF;
END $$;

CREATE TABLE public.brain_collaboration_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expert_id uuid NOT NULL REFERENCES public.experts(id) ON DELETE CASCADE,
  collaborator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  permission text NOT NULL CHECK (permission IN ('view', 'comment', 'contribute', 'review')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT brain_collaboration_not_self CHECK (owner_id <> collaborator_id),
  CONSTRAINT brain_collaboration_revocation_consistent CHECK (
    (status = 'active' AND revoked_at IS NULL) OR
    (status = 'revoked' AND revoked_at IS NOT NULL)
  ),
  CONSTRAINT brain_collaboration_one_grant_per_expert UNIQUE (brain_id, expert_id)
);

CREATE INDEX brain_collaboration_active_by_collaborator
  ON public.brain_collaboration_grants(collaborator_id, expires_at)
  WHERE status = 'active';
CREATE INDEX brain_collaboration_by_owner
  ON public.brain_collaboration_grants(owner_id, brain_id);

CREATE TABLE public.brain_collaboration_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
  grant_id uuid REFERENCES public.brain_collaboration_grants(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expert_id uuid REFERENCES public.experts(id) ON DELETE SET NULL,
  collaborator_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('granted', 'updated', 'revoked')),
  permission text CHECK (permission IS NULL OR permission IN ('view', 'comment', 'contribute', 'review')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brain_collaboration_events_by_brain
  ON public.brain_collaboration_events(brain_id, occurred_at DESC);

-- Idempotent mutation receipts prevent a retried network request from
-- re-applying a permission change or duplicating its audit event.
CREATE TABLE public.brain_collaboration_operation_receipts (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('set_grant', 'revoke_grant')),
  request_fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, operation_id)
);

ALTER TABLE public.brain_collaboration_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_collaboration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_collaboration_operation_receipts ENABLE ROW LEVEL SECURITY;

-- No browser role receives direct table access. All access is through the
-- authenticated API server and narrow service-role-only RPCs.
REVOKE ALL ON TABLE public.brain_collaboration_grants FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.brain_collaboration_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.brain_collaboration_operation_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brain_collaboration_set_grant_v1(
  p_actor_id uuid,
  p_brain_id text,
  p_expert_id uuid,
  p_permission text,
  p_expires_at timestamptz,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_collaborator_id uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_previous_status text;
  v_action text;
  v_fingerprint text;
  v_receipt public.brain_collaboration_operation_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' OR
     p_expert_id IS NULL OR p_operation_id IS NULL OR
     p_permission IS NULL OR p_permission NOT IN ('view', 'comment', 'contribute', 'review') OR
     (p_expires_at IS NOT NULL AND p_expires_at <= now()) THEN
    RAISE EXCEPTION 'Invalid Brain collaboration grant' USING ERRCODE = '22023';
  END IF;

  -- Validate current ownership before consulting a replay receipt. A stale
  -- receipt must not return data after ownership has changed or been removed.
  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_owner IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the Brain owner can grant access' USING ERRCODE = '42501';
  END IF;

  SELECT user_id INTO v_collaborator_id
  FROM public.experts
  WHERE id = p_expert_id
    AND credential_status = 'verified'
    AND is_public IS TRUE
    AND user_id IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verified expert not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_actor_id = v_collaborator_id THEN
    RAISE EXCEPTION 'You cannot grant Brain access to yourself' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'set_grant', p_brain_id, p_expert_id::text, p_permission, coalesce(p_expires_at::text, 'never')));
  SELECT * INTO v_receipt
  FROM public.brain_collaboration_operation_receipts
  WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'set_grant' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID was reused with a different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  SELECT status INTO v_previous_status
  FROM public.brain_collaboration_grants
  WHERE brain_id = p_brain_id AND expert_id = p_expert_id
  FOR UPDATE;

  INSERT INTO public.brain_collaboration_grants (
    brain_id, owner_id, expert_id, collaborator_id, permission, status, expires_at,
    created_at, updated_at, revoked_at
  )
  VALUES (
    p_brain_id, p_actor_id, p_expert_id, v_collaborator_id, p_permission, 'active',
    p_expires_at, now(), now(), NULL
  )
  ON CONFLICT (brain_id, expert_id) DO UPDATE SET
    owner_id = EXCLUDED.owner_id,
    collaborator_id = EXCLUDED.collaborator_id,
    permission = EXCLUDED.permission,
    status = 'active',
    expires_at = EXCLUDED.expires_at,
    updated_at = now(),
    revoked_at = NULL
  RETURNING * INTO v_grant;

  v_action := CASE
    WHEN v_previous_status IS NULL THEN 'granted'
    WHEN v_previous_status = 'revoked' THEN 'granted'
    ELSE 'updated'
  END;

  INSERT INTO public.brain_collaboration_events (
    brain_id, grant_id, actor_id, expert_id, collaborator_id, action, permission
  ) VALUES (
    p_brain_id, v_grant.id, p_actor_id, p_expert_id, v_collaborator_id, v_action, p_permission
  );

  v_result := jsonb_build_object(
    'grant', jsonb_build_object(
      'id', v_grant.id,
      'brainId', v_grant.brain_id,
      'expertId', v_grant.expert_id,
      'permission', v_grant.permission,
      'status', v_grant.status,
      'expiresAt', v_grant.expires_at,
      'createdAt', v_grant.created_at,
      'updatedAt', v_grant.updated_at
    ),
    'replayed', false
  );

  INSERT INTO public.brain_collaboration_operation_receipts (
    actor_id, operation_id, action, request_fingerprint, result
  ) VALUES (
    p_actor_id, p_operation_id, 'set_grant', v_fingerprint, v_result
  );

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_revoke_grant_v1(
  p_actor_id uuid,
  p_brain_id text,
  p_grant_id uuid,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_operation_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' OR
     p_grant_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain collaboration revocation' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_owner IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the Brain owner can revoke access' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'revoke_grant', p_brain_id, p_grant_id::text));
  SELECT * INTO v_receipt
  FROM public.brain_collaboration_operation_receipts
  WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'revoke_grant' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID was reused with a different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  UPDATE public.brain_collaboration_grants
  SET status = 'revoked', revoked_at = now(), updated_at = now()
  WHERE id = p_grant_id AND brain_id = p_brain_id AND status = 'active'
  RETURNING * INTO v_grant;

  IF FOUND THEN
    INSERT INTO public.brain_collaboration_events (
      brain_id, grant_id, actor_id, expert_id, collaborator_id, action, permission
    ) VALUES (
      p_brain_id, v_grant.id, p_actor_id, v_grant.expert_id, v_grant.collaborator_id, 'revoked', v_grant.permission
    );
    v_result := jsonb_build_object('grantId', v_grant.id, 'status', 'revoked', 'replayed', false);
  ELSE
    -- A request for a non-existent grant is not distinguishable from a grant
    -- outside this Brain. An already-revoked grant is safely idempotent.
    SELECT * INTO v_grant
    FROM public.brain_collaboration_grants
    WHERE id = p_grant_id AND brain_id = p_brain_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Grant not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_grant.status <> 'revoked' THEN
      RAISE EXCEPTION 'Grant could not be revoked' USING ERRCODE = '40001';
    END IF;
    v_result := jsonb_build_object('grantId', v_grant.id, 'status', 'revoked', 'replayed', false);
  END IF;

  INSERT INTO public.brain_collaboration_operation_receipts (
    actor_id, operation_id, action, request_fingerprint, result
  ) VALUES (
    p_actor_id, p_operation_id, 'revoke_grant', v_fingerprint, v_result
  );

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_list_grants_v1(
  p_actor_id uuid,
  p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' THEN
    RAISE EXCEPTION 'Invalid Brain grant-list request' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF v_owner IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the Brain owner can list access grants' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id,
    'brainId', g.brain_id,
    'expertId', g.expert_id,
    'displayName', e.display_name,
    'expertise', e.expertise,
    'permission', g.permission,
    'status', g.status,
    'expiresAt', g.expires_at,
    'createdAt', g.created_at,
    'updatedAt', g.updated_at,
    'revokedAt', g.revoked_at
  ) ORDER BY g.updated_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.brain_collaboration_grants g
  JOIN public.experts e ON e.id = g.expert_id
  WHERE g.brain_id = p_brain_id;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_list_shared_v1(p_actor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated identity required' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'brain', jsonb_build_object(
      'id', b.id,
      'authorId', b.author_id,
      'title', b.title,
      'category', b.category,
      'description', b.description,
      'createdAt', b.created_at
    ),
    'grant', jsonb_build_object(
      'id', g.id,
      'expertId', g.expert_id,
      'permission', g.permission,
      'expiresAt', g.expires_at
    )
  ) ORDER BY g.updated_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.brain_collaboration_grants g
  JOIN public.brains b ON b.id = g.brain_id
  WHERE g.collaborator_id = p_actor_id
    AND g.owner_id = b.author_id
    AND g.status = 'active'
    AND (g.expires_at IS NULL OR g.expires_at > now());
  RETURN v_result;
END;
$$;

-- This is the shared-library read path. It intentionally does not return
-- private attachment payloads/URLs; Storage access needs a separate signed-
-- URL authorization endpoint using the same grant and expiry checks.
CREATE OR REPLACE FUNCTION public.brain_collaboration_read_detail_v1(
  p_actor_id uuid,
  p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' THEN
    RAISE EXCEPTION 'Authenticated identity and Brain are required' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_grant
  FROM public.brain_collaboration_grants
  WHERE brain_id = p_brain_id
    AND collaborator_id = p_actor_id
    AND owner_id = v_owner
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active Brain collaboration grant not found' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'brain', jsonb_build_object(
      'id', b.id,
      'author_id', b.author_id,
      'title', b.title,
      'category', b.category,
      'description', b.description,
      'root_node_id', b.root_node_id,
      'is_public', b.is_public,
      'is_favorite', false,
      'repo_status', b.repo_status,
      'active_branch', b.active_branch,
      'created_at', b.created_at
    ),
    'nodes', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', n.id,
        'brain_id', n.brain_id,
        'node_type', n.node_type,
        'question_text', n.question_text,
        'result_text', n.result_text,
        'next_steps', n.next_steps,
        'if_true_node_id', n.if_true_node_id,
        'if_false_node_id', n.if_false_node_id,
        'attachments', '[]'::jsonb
      ) ORDER BY n.id)
      FROM public.brain_nodes n
      WHERE n.brain_id = b.id
    ), '[]'::jsonb),
    'access', jsonb_build_object(
      'permission', v_grant.permission,
      'grant_id', v_grant.id,
      'expert_id', v_grant.expert_id,
      'expires_at', v_grant.expires_at
    )
  ) INTO v_result
  FROM public.brains b
  WHERE b.id = p_brain_id AND b.author_id = v_owner;

  RETURN v_result;
END;
$$;

-- API feature flag remains disabled until the connected deployment is
-- reconciled and the two-account acceptance suite passes.
INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('brain_collaboration_v1', false)
ON CONFLICT (name) DO NOTHING;

-- RPC functions are available only to the API server's service role. The
-- server must authenticate the caller with Supabase Auth and pass the UUID
-- obtained from that verified token; never accept actor_id from a request body.
REVOKE ALL ON FUNCTION public.brain_collaboration_set_grant_v1(uuid,text,uuid,text,timestamptz,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_revoke_grant_v1(uuid,text,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_list_grants_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_list_shared_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_read_detail_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.brain_collaboration_set_grant_v1(uuid,text,uuid,text,timestamptz,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_revoke_grant_v1(uuid,text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_list_grants_v1(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_list_shared_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_read_detail_v1(uuid,text) TO service_role;
