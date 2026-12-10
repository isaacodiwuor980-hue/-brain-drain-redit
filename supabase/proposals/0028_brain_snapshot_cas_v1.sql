-- BRAIN SNAPSHOT CAS V1 — PROPOSAL ONLY.
-- Do not apply until the primary schema, migration ledger, backup/restore path,
-- storage policy and two-account staging contract have been reviewed.
--
-- This replaces the revoked save_brain_atomic writer. It does not accept an
-- owner ID from the browser: the API must pass the UUID from a verified
-- Supabase Auth token. Every write is owner-scoped, revision-checked and
-- operation-idempotent.
--
-- Attachments containing inline data are intentionally rejected. A signed
-- private-media upload/read path must be implemented before attachment bytes
-- can be synchronized or shared. The RPC never silently drops them.

ALTER TABLE public.brains
  ADD COLUMN IF NOT EXISTS client_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.brain_nodes
  ADD COLUMN IF NOT EXISTS client_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.brain_sync_state (
  brain_id text PRIMARY KEY REFERENCES public.brains(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Existing owned cloud Brains start at revision 1. This is metadata-only:
-- no Brain or Node content is rewritten by this backfill.
INSERT INTO public.brain_sync_state (brain_id, owner_id, revision)
SELECT id, author_id, 1
FROM public.brains
WHERE author_id IS NOT NULL
ON CONFLICT (brain_id) DO NOTHING;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('brain_snapshot_cas_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.brain_sync_receipts (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  brain_id text NOT NULL,
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  request_fingerprint text NOT NULL,
  resulting_revision bigint NOT NULL CHECK (resulting_revision > 0),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, operation_id)
);

ALTER TABLE public.brain_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_sync_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brain_sync_state, public.brain_sync_receipts
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.read_brain_sync_state_v1(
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
  v_revision bigint;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid Brain sync-state request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('exists', false, 'brainId', p_brain_id, 'revision', 0);
  END IF;

  IF v_owner IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Brain ownership required' USING ERRCODE = '42501';
  END IF;

  SELECT revision INTO v_revision
  FROM public.brain_sync_state
  WHERE brain_id = p_brain_id
    AND owner_id = p_actor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain sync state is not initialized; reconcile the migration before saving' USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object(
    'exists', true,
    'brainId', p_brain_id,
    'revision', v_revision
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_brain_snapshot_v1(
  p_actor_id uuid,
  p_expected_revision bigint,
  p_operation_id uuid,
  p_brain jsonb,
  p_nodes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_brain_id text;
  v_owner uuid;
  v_state public.brain_sync_state%rowtype;
  v_receipt public.brain_sync_receipts%rowtype;
  v_brain_metadata jsonb;
  v_fingerprint text;
  v_current_revision bigint;
  v_next_revision bigint;
  v_expected_nodes integer;
  v_written_nodes integer;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 0 OR
     p_operation_id IS NULL OR jsonb_typeof(p_brain) IS DISTINCT FROM 'object' OR
     jsonb_typeof(p_nodes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid Brain snapshot request' USING ERRCODE = '22023';
  END IF;

  v_brain_id := p_brain->>'id';
  v_expected_nodes := jsonb_array_length(p_nodes);

  IF v_brain_id IS NULL OR v_brain_id !~ '^[A-Za-z0-9_-]{1,120}$' OR
     jsonb_typeof(p_brain->'title') IS DISTINCT FROM 'string' OR
     length(btrim(p_brain->>'title')) NOT BETWEEN 1 AND 300 OR
     length(coalesce(p_brain->>'category', '')) > 300 OR
     length(coalesce(p_brain->>'description', '')) > 20000 OR
     v_expected_nodes > 500 OR
     octet_length(p_brain::text) + octet_length(p_nodes::text) > 1048576 THEN
    RAISE EXCEPTION 'Brain snapshot is outside the supported limits' USING ERRCODE = '22023';
  END IF;

  IF p_brain ? 'brain_type' AND p_brain->'brain_type' <> 'null'::jsonb AND
     p_brain->>'brain_type' NOT IN ('knowledge', 'method', 'project', 'decision') THEN
    RAISE EXCEPTION 'Invalid Brain type' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_brain->>'summary', '')) > 5000 OR
     (p_brain ? 'tags' AND jsonb_typeof(p_brain->'tags') IS DISTINCT FROM 'array') OR
     (p_brain ? 'related_brain_ids' AND jsonb_typeof(p_brain->'related_brain_ids') IS DISTINCT FROM 'array') OR
     (p_brain ? 'source_refs' AND jsonb_typeof(p_brain->'source_refs') IS DISTINCT FROM 'array') OR
     (p_brain ? 'contributors' AND jsonb_typeof(p_brain->'contributors') IS DISTINCT FROM 'array') OR
     CASE WHEN jsonb_typeof(p_brain->'tags') = 'array' THEN jsonb_array_length(p_brain->'tags') ELSE 0 END > 50 OR
     CASE WHEN jsonb_typeof(p_brain->'related_brain_ids') = 'array' THEN jsonb_array_length(p_brain->'related_brain_ids') ELSE 0 END > 100 OR
     CASE WHEN jsonb_typeof(p_brain->'source_refs') = 'array' THEN jsonb_array_length(p_brain->'source_refs') ELSE 0 END > 100 OR
     CASE WHEN jsonb_typeof(p_brain->'contributors') = 'array' THEN jsonb_array_length(p_brain->'contributors') ELSE 0 END > 100 THEN
    RAISE EXCEPTION 'Invalid Brain metadata' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_brain->'source_refs') = 'array'
        THEN p_brain->'source_refs' ELSE '[]'::jsonb END
    ) AS item(value)
    WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
       OR item.value->>'type' NOT IN ('post', 'brain', 'url')
       OR length(coalesce(item.value->>'id', '')) NOT BETWEEN 1 AND 500
       OR length(coalesce(item.value->>'label', '')) > 500
  ) OR EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_brain->'contributors') = 'array'
        THEN p_brain->'contributors' ELSE '[]'::jsonb END
    ) AS item(value)
    WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
       OR length(coalesce(item.value->>'name', '')) NOT BETWEEN 1 AND 160
       OR length(coalesce(item.value->>'role', '')) > 160
  ) THEN
    RAISE EXCEPTION 'Invalid Brain source or contributor metadata' USING ERRCODE = '22023';
  END IF;

  IF p_brain->>'root_node_id' IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_nodes) AS node(value)
    WHERE node.value->>'id' = p_brain->>'root_node_id'
  ) THEN
    RAISE EXCEPTION 'Brain root must reference a node in this snapshot' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_nodes) AS node(value)
    WHERE jsonb_typeof(node.value) IS DISTINCT FROM 'object'
       OR node.value->>'brain_id' IS DISTINCT FROM v_brain_id
       OR node.value->>'id' IS NULL
       OR node.value->>'id' !~ '^[A-Za-z0-9_-]{1,120}$'
       OR node.value->>'node_type' IS NULL
       OR node.value->>'node_type' NOT IN ('question', 'outcome')
       OR length(coalesce(node.value->>'question_text', '')) > 10000
       OR length(coalesce(node.value->>'result_text', '')) > 10000
       OR length(coalesce(node.value->>'next_steps', '')) > 10000
       OR (node.value ? 'attachments' AND node.value->'attachments' NOT IN ('[]'::jsonb, 'null'::jsonb))
       OR (node.value ? 'skillRef' AND node.value->'skillRef' <> 'null'::jsonb AND jsonb_typeof(node.value->'skillRef') IS DISTINCT FROM 'object')
       OR (node.value ? 'habitNote' AND node.value->'habitNote' <> 'null'::jsonb AND jsonb_typeof(node.value->'habitNote') IS DISTINCT FROM 'object')
       OR length(coalesce(node.value->>'branch_id', '')) > 120
       OR length(coalesce(node.value->>'forked_from_node_id', '')) > 120
       OR (node.value ? 'position' AND node.value->'position' <> 'null'::jsonb AND jsonb_typeof(node.value->'position') IS DISTINCT FROM 'object')
  ) THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_nodes) AS node(value)
      WHERE jsonb_typeof(node.value->'attachments') = 'array'
        AND node.value->'attachments' <> '[]'::jsonb
    ) THEN
      RAISE EXCEPTION 'Brain attachments require the private media-sync path and were not uploaded' USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION 'Invalid Brain node snapshot' USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(DISTINCT node.value->>'id') FROM jsonb_array_elements(p_nodes) AS node(value)) <> v_expected_nodes THEN
    RAISE EXCEPTION 'Duplicate Brain node IDs' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_nodes) AS node(value)
    CROSS JOIN LATERAL (VALUES (node.value->>'if_true_node_id'), (node.value->>'if_false_node_id')) AS edge(id)
    WHERE edge.id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_nodes) AS target(value)
        WHERE target.value->>'id' = edge.id
      )
  ) THEN
    RAISE EXCEPTION 'Brain node links must remain within this snapshot' USING ERRCODE = '22023';
  END IF;

  v_brain_metadata := jsonb_strip_nulls(jsonb_build_object(
    'brain_type', p_brain->'brain_type',
    'summary', p_brain->'summary',
    'tags', p_brain->'tags',
    'related_brain_ids', p_brain->'related_brain_ids',
    'source_refs', p_brain->'source_refs',
    'contributors', p_brain->'contributors'
  ));

  PERFORM pg_advisory_xact_lock(hashtextextended('brain-op:' || p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(jsonb_build_object(
    'expected_revision', p_expected_revision,
    'brain', p_brain,
    'nodes', p_nodes
  )::text);

  SELECT * INTO v_receipt
  FROM public.brain_sync_receipts
  WHERE owner_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.brain_id IS DISTINCT FROM v_brain_id OR
       v_receipt.expected_revision IS DISTINCT FROM p_expected_revision OR
       v_receipt.request_fingerprint IS DISTINCT FROM v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different Brain content' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('brain-doc:' || v_brain_id, 0));
  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = v_brain_id
  FOR UPDATE;

  IF NOT FOUND THEN
    IF p_expected_revision <> 0 THEN
      RAISE EXCEPTION 'Brain revision changed before creation' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.brains (
      id, author_id, title, category, description, root_node_id,
      is_public, is_favorite, repo_status, active_branch, client_metadata
    ) VALUES (
      v_brain_id, p_actor_id, btrim(p_brain->>'title'),
      coalesce(p_brain->>'category', ''), coalesce(p_brain->>'description', ''),
      p_brain->>'root_node_id', false,
      coalesce((p_brain->>'isFavorite')::boolean, false),
      coalesce(p_brain->>'repo_status', 'private'),
      p_brain->>'active_branch', v_brain_metadata
    );
    v_current_revision := 0;
  ELSE
    IF v_owner IS DISTINCT FROM p_actor_id THEN
      RAISE EXCEPTION 'Brain ownership conflict' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_state
    FROM public.brain_sync_state
    WHERE brain_id = v_brain_id AND owner_id = p_actor_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Brain sync state is not initialized; reconcile the migration before saving' USING ERRCODE = '55000';
    END IF;
    v_current_revision := v_state.revision;
  END IF;

  IF v_current_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Brain revision conflict' USING ERRCODE = '40001';
  END IF;

  IF v_current_revision = 0 THEN
    v_next_revision := 1;
  ELSE
    v_next_revision := v_current_revision + 1;
    UPDATE public.brains
    SET title = btrim(p_brain->>'title'),
        category = coalesce(p_brain->>'category', ''),
        description = coalesce(p_brain->>'description', ''),
        root_node_id = p_brain->>'root_node_id',
        is_favorite = coalesce((p_brain->>'isFavorite')::boolean, false),
        repo_status = coalesce(p_brain->>'repo_status', 'private'),
        active_branch = p_brain->>'active_branch',
        client_metadata = v_brain_metadata,
        updated_at = now()
    WHERE id = v_brain_id AND author_id = p_actor_id;
  END IF;

  INSERT INTO public.brain_nodes (
    id, brain_id, node_type, question_text, result_text, next_steps,
    if_true_node_id, if_false_node_id, attachments, position, client_metadata
  )
  SELECT
    node.value->>'id', v_brain_id, node.value->>'node_type',
    node.value->>'question_text', node.value->>'result_text', node.value->>'next_steps',
    node.value->>'if_true_node_id', node.value->>'if_false_node_id',
    '[]'::jsonb, node.value->'position',
    jsonb_strip_nulls(jsonb_build_object(
      'branch_id', node.value->'branch_id',
      'forked_from_node_id', node.value->'forked_from_node_id',
      'skillRef', node.value->'skillRef',
      'habitNote', node.value->'habitNote'
    ))
  FROM jsonb_array_elements(p_nodes) AS node(value)
  ON CONFLICT (id) DO UPDATE SET
    node_type = EXCLUDED.node_type,
    question_text = EXCLUDED.question_text,
    result_text = EXCLUDED.result_text,
    next_steps = EXCLUDED.next_steps,
    if_true_node_id = EXCLUDED.if_true_node_id,
    if_false_node_id = EXCLUDED.if_false_node_id,
    position = EXCLUDED.position,
    client_metadata = EXCLUDED.client_metadata
  WHERE public.brain_nodes.brain_id = EXCLUDED.brain_id;

  GET DIAGNOSTICS v_written_nodes = ROW_COUNT;
  IF v_written_nodes <> v_expected_nodes THEN
    RAISE EXCEPTION 'A node ID is already owned by another Brain' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.brain_nodes existing
  WHERE existing.brain_id = v_brain_id
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_nodes) AS proposed(value)
      WHERE proposed.value->>'id' = existing.id
    );

  IF v_current_revision = 0 THEN
    INSERT INTO public.brain_sync_state (brain_id, owner_id, revision)
    VALUES (v_brain_id, p_actor_id, v_next_revision);
  ELSE
    UPDATE public.brain_sync_state
    SET revision = v_next_revision, updated_at = now()
    WHERE brain_id = v_brain_id AND owner_id = p_actor_id;
  END IF;

  v_result := jsonb_build_object(
    'brainId', v_brain_id,
    'revision', v_next_revision,
    'nodeCount', v_expected_nodes,
    'replayed', false
  );

  INSERT INTO public.brain_sync_receipts (
    owner_id, operation_id, brain_id, expected_revision,
    request_fingerprint, resulting_revision, result
  ) VALUES (
    p_actor_id, p_operation_id, v_brain_id, p_expected_revision,
    v_fingerprint, v_next_revision, v_result
  );

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.read_brain_detail_v3(
  p_id text,
  p_uid uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'brain', jsonb_build_object(
      'id', b.id,
      'author_id', b.author_id,
      'title', b.title,
      'category', b.category,
      'description', b.description,
      'root_node_id', b.root_node_id,
      'is_public', b.is_public,
      'is_favorite', b.is_favorite,
      'repo_status', b.repo_status,
      'active_branch', b.active_branch,
      'created_at', b.created_at,
      'client_metadata', b.client_metadata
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
        'attachments', n.attachments,
        'position', n.position,
        'client_metadata', n.client_metadata
      ) ORDER BY n.id)
      FROM public.brain_nodes n
      WHERE n.brain_id = b.id
    ), '[]'::jsonb),
    'sync', jsonb_build_object(
      'revision', coalesce((
        SELECT s.revision FROM public.brain_sync_state s WHERE s.brain_id = b.id
      ), 0)
    )
  )
  FROM public.brains b
  WHERE b.id = p_id
    AND (b.is_public IS TRUE OR (p_uid IS NOT NULL AND b.author_id = p_uid));
$$;

REVOKE ALL ON FUNCTION public.read_brain_sync_state_v1(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_brain_detail_v3(text,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_brain_sync_state_v1(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.read_brain_detail_v3(text,uuid) TO service_role;

DO $verify_brain_sync_privileges$
BEGIN
  IF has_function_privilege('anon', 'public.read_brain_sync_state_v1(uuid,text)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.read_brain_sync_state_v1(uuid,text)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.read_brain_sync_state_v1(uuid,text)', 'EXECUTE') = false
    OR has_function_privilege('anon', 'public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)', 'EXECUTE') = false
    OR has_function_privilege('anon', 'public.read_brain_detail_v3(text,uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.read_brain_detail_v3(text,uuid)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.read_brain_detail_v3(text,uuid)', 'EXECUTE') = false
  THEN
    RAISE EXCEPTION 'Unexpected Brain snapshot RPC privileges';
  END IF;
END;
$verify_brain_sync_privileges$;
