-- Real Human Coordination Git-style repository proposal v1.
--
-- Proposal only. Depends on brain_collaboration_access_v1.sql having been
-- reviewed and applied to an isolated, restored copy of the reconciled target
-- schema. Do not apply to staging or primary from this proposal alone.
--
-- Brain/node IDs intentionally remain TEXT (0001_initial_schema.sql).
-- A commit is an immutable, server-authorized, allowlisted snapshot. Private
-- attachments are not included in collaboration snapshots in this version.
-- A merge is compare-and-swap against the exact main-branch head; stale
-- requests are marked conflicted rather than auto-rebased or overwritten.
--
-- Dependency: apply/review supabase/proposals/0028_brain_snapshot_cas_v1.sql
-- first in the same planned migration set. It adds client_metadata columns
-- used below to preserve Brain/Node metadata. Private attachments are not
-- copied into repository snapshots.

DO $$
BEGIN
  IF to_regclass('public.brains') IS NULL
    OR to_regclass('public.brain_nodes') IS NULL
    OR to_regclass('public.brain_collaboration_grants') IS NULL THEN
    RAISE EXCEPTION 'Git collaboration requires Brain tables and access-grant proposal';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brains' AND column_name='client_metadata' AND data_type='jsonb'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brain_nodes' AND column_name='client_metadata' AND data_type='jsonb'
  ) THEN
    RAISE EXCEPTION 'Git collaboration requires 0028_brain_snapshot_cas_v1 client_metadata columns';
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
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brain_nodes' AND column_name='if_true_node_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brain_nodes' AND column_name='if_false_node_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='brain_nodes' AND column_name='position'
  ) THEN
    RAISE EXCEPTION 'Git collaboration Brain/node columns differ from reviewed repository baseline';
  END IF;
END $$;

CREATE TABLE public.brain_collaboration_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  grant_id uuid REFERENCES public.brain_collaboration_grants(id) ON DELETE SET NULL,
  name text NOT NULL,
  is_main boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'merged', 'closed')),
  base_commit_id uuid,
  head_commit_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brain_collaboration_branch_name_valid CHECK (
    length(name) BETWEEN 1 AND 80 AND name !~ '\.\.' AND name !~ '[[:cntrl:]]'
  ),
  CONSTRAINT brain_collaboration_main_identity CHECK (
    (is_main IS TRUE AND grant_id IS NULL) OR
    (is_main IS FALSE AND grant_id IS NOT NULL)
  ),
  UNIQUE (brain_id, name)
);

CREATE UNIQUE INDEX brain_collaboration_one_main_branch
  ON public.brain_collaboration_branches(brain_id) WHERE is_main IS TRUE;
CREATE INDEX brain_collaboration_branches_creator
  ON public.brain_collaboration_branches(brain_id, created_by, state);

CREATE TABLE public.brain_collaboration_commits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.brain_collaboration_branches(id) ON DELETE CASCADE,
  parent_commit_id uuid REFERENCES public.brain_collaboration_commits(id) ON DELETE SET NULL,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  committed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brain_collaboration_commit_snapshot_brain CHECK (
    snapshot ? 'brain' AND snapshot ? 'nodes' AND jsonb_typeof(snapshot->'nodes') = 'array'
  )
);
CREATE INDEX brain_collaboration_commits_branch
  ON public.brain_collaboration_commits(branch_id, created_at DESC);

ALTER TABLE public.brain_collaboration_branches
  ADD CONSTRAINT brain_collaboration_branch_base_commit_fk
    FOREIGN KEY (base_commit_id) REFERENCES public.brain_collaboration_commits(id) ON DELETE SET NULL,
  ADD CONSTRAINT brain_collaboration_branch_head_commit_fk
    FOREIGN KEY (head_commit_id) REFERENCES public.brain_collaboration_commits(id) ON DELETE SET NULL;

CREATE TABLE public.brain_collaboration_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
  source_branch_id uuid NOT NULL REFERENCES public.brain_collaboration_branches(id) ON DELETE CASCADE,
  target_branch_id uuid NOT NULL REFERENCES public.brain_collaboration_branches(id) ON DELETE CASCADE,
  source_commit_id uuid NOT NULL REFERENCES public.brain_collaboration_commits(id) ON DELETE RESTRICT,
  base_target_commit_id uuid REFERENCES public.brain_collaboration_commits(id) ON DELETE SET NULL,
  merged_commit_id uuid REFERENCES public.brain_collaboration_commits(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'changes_requested', 'rejected', 'merged', 'closed', 'conflicted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
CREATE INDEX brain_collaboration_change_requests_owner
  ON public.brain_collaboration_change_requests(brain_id, status, updated_at DESC);
CREATE INDEX brain_collaboration_change_requests_creator
  ON public.brain_collaboration_change_requests(created_by, status, updated_at DESC);

CREATE TABLE public.brain_collaboration_review_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  change_request_id uuid NOT NULL REFERENCES public.brain_collaboration_change_requests(id) ON DELETE CASCADE,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  node_id text,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX brain_collaboration_review_comments_request
  ON public.brain_collaboration_review_comments(change_request_id, created_at);

CREATE TABLE public.brain_collaboration_git_receipts (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('init_repository', 'sync_main_snapshot', 'create_branch', 'append_commit', 'open_change_request', 'resubmit_change_request', 'review_comment', 'review_change_request', 'merge_change_request')),
  request_fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, operation_id)
);

ALTER TABLE public.brain_collaboration_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_collaboration_commits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_collaboration_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_collaboration_review_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_collaboration_git_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.brain_collaboration_branches, public.brain_collaboration_commits,
  public.brain_collaboration_change_requests, public.brain_collaboration_review_comments,
  public.brain_collaboration_git_receipts FROM PUBLIC, anon, authenticated, service_role;

-- Always derive the initial or submitted snapshot from a curated allowlist.
-- Attachment payloads/URLs are excluded from contributor snapshots; they
-- require a separate object-level authorization service.
CREATE OR REPLACE FUNCTION public.brain_collaboration_snapshot_live_v1(p_brain_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_brain public.brains%rowtype;
  v_nodes jsonb;
BEGIN
  SELECT * INTO v_brain FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id,
    'brain_id', n.brain_id,
    'node_type', n.node_type,
    'question_text', n.question_text,
    'result_text', n.result_text,
    'next_steps', n.next_steps,
    'if_true_node_id', n.if_true_node_id,
    'if_false_node_id', n.if_false_node_id,
    'position', n.position,
    'branch_id', n.client_metadata->'branch_id',
    'forked_from_node_id', n.client_metadata->'forked_from_node_id',
    'skillRef', n.client_metadata->'skillRef',
    'habitNote', n.client_metadata->'habitNote'
  ) ORDER BY n.id), '[]'::jsonb)
  INTO v_nodes
  FROM public.brain_nodes n
  WHERE n.brain_id = p_brain_id;

  RETURN jsonb_build_object(
    'brain', jsonb_build_object(
      'id', v_brain.id,
      'title', v_brain.title,
      'category', v_brain.category,
      'description', v_brain.description,
      'root_node_id', v_brain.root_node_id,
      'brain_type', v_brain.client_metadata->'brain_type',
      'summary', v_brain.client_metadata->'summary',
      'tags', v_brain.client_metadata->'tags',
      'related_brain_ids', v_brain.client_metadata->'related_brain_ids',
      'source_refs', v_brain.client_metadata->'source_refs',
      'contributors', v_brain.client_metadata->'contributors'
    ),
    'nodes', v_nodes
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_validate_snapshot_v1(
  p_brain_id text,
  p_snapshot jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_brain public.brains%rowtype;
  v_node jsonb;
  v_node_metadata jsonb;
  v_nodes jsonb := '[]'::jsonb;
  v_count integer;
  v_distinct integer;
  v_root text;
BEGIN
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object'
     OR jsonb_typeof(p_snapshot->'brain') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_snapshot->'nodes') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid Brain snapshot shape' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_brain FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;

  IF p_snapshot->'brain'->>'id' IS DISTINCT FROM p_brain_id THEN
    RAISE EXCEPTION 'Snapshot Brain ID does not match target' USING ERRCODE = '22023';
  END IF;

  IF length(coalesce(p_snapshot->'brain'->>'title', v_brain.title)) > 300
     OR length(coalesce(p_snapshot->'brain'->>'category', v_brain.category)) > 120
     OR length(coalesce(p_snapshot->'brain'->>'description', v_brain.description)) > 20000 THEN
    RAISE EXCEPTION 'Brain metadata exceeds allowed length' USING ERRCODE = '22023';
  END IF;

  SELECT count(*)::integer, count(DISTINCT value->>'id')::integer
    INTO v_count, v_distinct
  FROM jsonb_array_elements(p_snapshot->'nodes');
  IF v_count > 5000 OR v_count <> v_distinct THEN
    RAISE EXCEPTION 'Brain snapshot contains too many or duplicate nodes' USING ERRCODE = '22023';
  END IF;

  FOR v_node IN SELECT value FROM jsonb_array_elements(p_snapshot->'nodes') LOOP
    IF jsonb_typeof(v_node) <> 'object'
       OR coalesce(v_node->>'id', '') = ''
       OR length(v_node->>'id') > 128
       OR v_node->>'node_type' IS NULL
       OR v_node->>'node_type' NOT IN ('question', 'outcome')
       OR (v_node->>'brain_id') IS DISTINCT FROM p_brain_id THEN
      RAISE EXCEPTION 'Brain snapshot contains an invalid node' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.brain_nodes other
      WHERE other.id = v_node->>'id' AND other.brain_id <> p_brain_id
    ) THEN
      RAISE EXCEPTION 'Node ID belongs to another Brain' USING ERRCODE = '22023';
    END IF;

    -- Keep skill/habit references and lineage sourced from the canonical
    -- row, never from contributor-supplied JSON. Shared snapshots contain no
    -- private attachments.
    SELECT coalesce(client_metadata, '{}'::jsonb)
      INTO v_node_metadata
      FROM public.brain_nodes
      WHERE id = v_node->>'id' AND brain_id = p_brain_id;
    IF NOT FOUND THEN v_node_metadata := '{}'::jsonb; END IF;

    v_nodes := v_nodes || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', v_node->>'id',
      'brain_id', p_brain_id,
      'node_type', v_node->>'node_type',
      'question_text', v_node->>'question_text',
      'result_text', v_node->>'result_text',
      'next_steps', v_node->>'next_steps',
      'if_true_node_id', v_node->>'if_true_node_id',
      'if_false_node_id', v_node->>'if_false_node_id',
      'position', v_node->'position',
      'branch_id', v_node_metadata->'branch_id',
      'forked_from_node_id', v_node_metadata->'forked_from_node_id',
      'skillRef', v_node_metadata->'skillRef',
      'habitNote', v_node_metadata->'habitNote'
    )));
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_nodes) AS node(value)
    CROSS JOIN LATERAL (VALUES (node.value->>'if_true_node_id'), (node.value->>'if_false_node_id')) edge(target_id)
    WHERE edge.target_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_nodes) AS candidate(value)
        WHERE candidate.value->>'id' = edge.target_id
      )
  ) THEN
    RAISE EXCEPTION 'Brain snapshot contains a dangling graph edge' USING ERRCODE = '22023';
  END IF;

  v_root := coalesce(p_snapshot->'brain'->>'root_node_id', v_brain.root_node_id);
  IF v_root IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_nodes) AS node(value) WHERE node.value->>'id' = v_root
  ) THEN
    RAISE EXCEPTION 'Brain root does not exist in snapshot' USING ERRCODE = '22023';
  END IF;

  RETURN jsonb_build_object(
    'brain', jsonb_build_object(
      'id', p_brain_id,
      'title', coalesce(p_snapshot->'brain'->>'title', v_brain.title),
      'category', coalesce(p_snapshot->'brain'->>'category', v_brain.category),
      'description', coalesce(p_snapshot->'brain'->>'description', v_brain.description),
      'root_node_id', v_root,
      'brain_type', v_brain.client_metadata->'brain_type',
      'summary', v_brain.client_metadata->'summary',
      'tags', v_brain.client_metadata->'tags',
      'related_brain_ids', v_brain.client_metadata->'related_brain_ids',
      'source_refs', v_brain.client_metadata->'source_refs',
      'contributors', v_brain.client_metadata->'contributors'
    ),
    'nodes', v_nodes
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_init_repository_v1(
  p_actor_id uuid, p_brain_id text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_branch public.brain_collaboration_branches%rowtype;
  v_commit public.brain_collaboration_commits%rowtype;
  v_snapshot jsonb;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid repository initialization' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF v_owner IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'Only the owner can initialize the Brain repository' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'init_repository', p_brain_id));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'init_repository' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  SELECT * INTO v_branch FROM public.brain_collaboration_branches
    WHERE brain_id = p_brain_id AND is_main IS TRUE FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO v_commit FROM public.brain_collaboration_commits WHERE id = v_branch.head_commit_id;
    v_result := jsonb_build_object('branchId', v_branch.id, 'commitId', v_commit.id, 'replayed', true);
  ELSE
    v_snapshot := public.brain_collaboration_snapshot_live_v1(p_brain_id);
    INSERT INTO public.brain_collaboration_branches (
      brain_id, owner_id, created_by, name, is_main, state
    ) VALUES (p_brain_id, p_actor_id, p_actor_id, 'main', true, 'active')
    RETURNING * INTO v_branch;

    INSERT INTO public.brain_collaboration_commits (
      brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
    ) VALUES (p_brain_id, v_branch.id, NULL, p_actor_id, p_actor_id, 'Initial repository snapshot', v_snapshot)
    RETURNING * INTO v_commit;

    UPDATE public.brain_collaboration_branches
      SET base_commit_id = v_commit.id, head_commit_id = v_commit.id, updated_at = now()
      WHERE id = v_branch.id;

    v_result := jsonb_build_object('branchId', v_branch.id, 'commitId', v_commit.id, 'replayed', false);
  END IF;

  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'init_repository', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_sync_main_snapshot_v1(
  p_actor_id uuid,
  p_brain_id text,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_main public.brain_collaboration_branches%rowtype;
  v_head public.brain_collaboration_commits%rowtype;
  v_commit public.brain_collaboration_commits%rowtype;
  v_snapshot jsonb;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
  v_conflicted integer := 0;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR
     p_brain_id !~ '^[A-Za-z0-9_-]{1,120}$' OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid main snapshot sync request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_owner IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the Brain owner can sync the main repository' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  -- Fingerprint the operation identity, not the mutable live snapshot. A retry
  -- after a later owner edit must replay the earlier successful result.
  v_fingerprint := md5(concat_ws('|', 'sync_main_snapshot', p_brain_id));

  SELECT * INTO v_receipt
  FROM public.brain_collaboration_git_receipts
  WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'sync_main_snapshot' OR
       v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused for a different main snapshot sync' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  SELECT * INTO v_main
  FROM public.brain_collaboration_branches
  WHERE brain_id = p_brain_id AND is_main IS TRUE AND state = 'active'
  FOR UPDATE;
  IF NOT FOUND OR v_main.head_commit_id IS NULL THEN
    RAISE EXCEPTION 'Initialize the main repository before syncing its snapshot' USING ERRCODE = '55000';
  END IF;

  v_snapshot := public.brain_collaboration_validate_snapshot_v1(
    p_brain_id,
    public.brain_collaboration_snapshot_live_v1(p_brain_id)
  );

  SELECT * INTO v_head
  FROM public.brain_collaboration_commits
  WHERE id = v_main.head_commit_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Main repository has no current commit' USING ERRCODE = '55000';
  END IF;

  IF v_head.snapshot IS NOT DISTINCT FROM v_snapshot THEN
    v_result := jsonb_build_object(
      'status', 'unchanged',
      'brainId', p_brain_id,
      'branchId', v_main.id,
      'commitId', v_head.id,
      'conflictedRequests', 0,
      'replayed', false
    );
  ELSE
    INSERT INTO public.brain_collaboration_commits (
      brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
    ) VALUES (
      p_brain_id, v_main.id, v_main.head_commit_id, p_actor_id, p_actor_id,
      'Owner sync: update main Brain snapshot', v_snapshot
    ) RETURNING * INTO v_commit;

    UPDATE public.brain_collaboration_branches
    SET head_commit_id = v_commit.id, updated_at = now()
    WHERE id = v_main.id;

    UPDATE public.brain_collaboration_change_requests
    SET status = 'conflicted', reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
    WHERE brain_id = p_brain_id
      AND target_branch_id = v_main.id
      AND status IN ('open', 'changes_requested');
    GET DIAGNOSTICS v_conflicted = ROW_COUNT;

    v_result := jsonb_build_object(
      'status', 'updated',
      'brainId', p_brain_id,
      'branchId', v_main.id,
      'previousCommitId', v_head.id,
      'commitId', v_commit.id,
      'conflictedRequests', v_conflicted,
      'replayed', false
    );
  END IF;

  INSERT INTO public.brain_collaboration_git_receipts(
    actor_id, operation_id, action, request_fingerprint, result
  ) VALUES (
    p_actor_id, p_operation_id, 'sync_main_snapshot', v_fingerprint, v_result
  );
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_create_branch_v1(
  p_actor_id uuid, p_brain_id text, p_name text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_main public.brain_collaboration_branches%rowtype;
  v_branch public.brain_collaboration_branches%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' OR
     p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 80 OR
     btrim(p_name) = 'main' OR btrim(p_name) !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$' OR
     position('..' in btrim(p_name)) > 0 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain branch request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_grant FROM public.brain_collaboration_grants
    WHERE brain_id = p_brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
      AND permission = 'contribute' AND status = 'active'
      AND (expires_at IS NULL OR expires_at > now())
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'create_branch', p_brain_id, btrim(p_name)));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'create_branch' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  SELECT * INTO v_main FROM public.brain_collaboration_branches
    WHERE brain_id = p_brain_id AND is_main IS TRUE AND state = 'active' FOR UPDATE;
  IF NOT FOUND OR v_main.head_commit_id IS NULL THEN
    RAISE EXCEPTION 'Owner has not initialized the Brain repository' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.brain_collaboration_branches (
    brain_id, owner_id, created_by, grant_id, name, is_main, state, base_commit_id, head_commit_id
  ) VALUES (
    p_brain_id, v_owner, p_actor_id, v_grant.id, btrim(p_name), false, 'active',
    v_main.head_commit_id, v_main.head_commit_id
  ) RETURNING * INTO v_branch;

  v_result := jsonb_build_object(
    'branchId', v_branch.id, 'brainId', v_branch.brain_id, 'name', v_branch.name,
    'baseCommitId', v_branch.base_commit_id, 'headCommitId', v_branch.head_commit_id, 'replayed', false
  );
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'create_branch', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_append_commit_v1(
  p_actor_id uuid, p_brain_id text, p_branch_id uuid, p_expected_head_commit_id uuid,
  p_message text, p_snapshot jsonb, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_branch public.brain_collaboration_branches%rowtype;
  v_grant public.brain_collaboration_grants%rowtype;
  v_snapshot jsonb;
  v_commit public.brain_collaboration_commits%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_branch_id IS NULL OR
     p_expected_head_commit_id IS NULL OR p_operation_id IS NULL OR
     p_message IS NULL OR length(btrim(p_message)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid Brain commit request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_branch FROM public.brain_collaboration_branches
    WHERE id = p_branch_id AND brain_id = p_brain_id AND state = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active branch not found' USING ERRCODE = 'P0002'; END IF;

  IF v_branch.is_main IS TRUE THEN
    IF p_actor_id IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Only the owner can commit to main' USING ERRCODE = '42501'; END IF;
  ELSE
    IF v_branch.created_by IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'Only the branch contributor can commit to this branch' USING ERRCODE = '42501'; END IF;
    SELECT * INTO v_grant FROM public.brain_collaboration_grants
      WHERE id = v_branch.grant_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission = 'contribute' AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now())
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501'; END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'append_commit', p_brain_id, p_branch_id::text, p_expected_head_commit_id::text, p_message, coalesce(p_snapshot::text, 'null')));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'append_commit' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_branch.head_commit_id IS DISTINCT FROM p_expected_head_commit_id THEN
    RETURN jsonb_build_object('status', 'conflict', 'expectedHeadCommitId', p_expected_head_commit_id, 'currentHeadCommitId', v_branch.head_commit_id);
  END IF;

  v_snapshot := public.brain_collaboration_validate_snapshot_v1(p_brain_id, p_snapshot);
  INSERT INTO public.brain_collaboration_commits (
    brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
  ) VALUES (
    p_brain_id, p_branch_id, v_branch.head_commit_id, p_actor_id, p_actor_id, btrim(p_message), v_snapshot
  ) RETURNING * INTO v_commit;

  UPDATE public.brain_collaboration_branches
    SET head_commit_id = v_commit.id, updated_at = now()
    WHERE id = p_branch_id;

  v_result := jsonb_build_object('status', 'committed', 'commitId', v_commit.id, 'branchId', p_branch_id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'append_commit', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_open_change_request_v1(
  p_actor_id uuid, p_brain_id text, p_source_branch_id uuid,
  p_title text, p_description text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_source public.brain_collaboration_branches%rowtype;
  v_main public.brain_collaboration_branches%rowtype;
  v_request public.brain_collaboration_change_requests%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_source_branch_id IS NULL OR
     p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 160 OR
     length(coalesce(p_description, '')) > 20000 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain change request' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_source FROM public.brain_collaboration_branches
    WHERE id = p_source_branch_id AND brain_id = p_brain_id AND is_main IS FALSE
      AND created_by = p_actor_id AND state = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contributor branch not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_grant FROM public.brain_collaboration_grants
    WHERE id = v_source.grant_id AND owner_id = v_owner AND collaborator_id = p_actor_id
      AND permission = 'contribute' AND status = 'active'
      AND (expires_at IS NULL OR expires_at > now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_main FROM public.brain_collaboration_branches
    WHERE brain_id = p_brain_id AND is_main IS TRUE AND state = 'active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Main repository branch not found' USING ERRCODE = '55000'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'open_change_request', p_brain_id, p_source_branch_id::text, btrim(p_title), coalesce(p_description, '')));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'open_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_source.head_commit_id IS NULL THEN RAISE EXCEPTION 'Source branch has no commit' USING ERRCODE = '55000'; END IF;
  IF v_source.head_commit_id IS NOT DISTINCT FROM v_source.base_commit_id THEN
    RAISE EXCEPTION 'Contributor branch has no committed changes to review' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.brain_collaboration_change_requests (
    brain_id, source_branch_id, target_branch_id, source_commit_id, base_target_commit_id,
    created_by, title, description, status
  ) VALUES (
    p_brain_id, p_source_branch_id, v_main.id, v_source.head_commit_id, v_source.base_commit_id,
    p_actor_id, btrim(p_title), coalesce(p_description, ''), 'open'
  ) RETURNING * INTO v_request;

  v_result := jsonb_build_object('changeRequestId', v_request.id, 'status', v_request.status, 'sourceCommitId', v_request.source_commit_id, 'baseTargetCommitId', v_request.base_target_commit_id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'open_change_request', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_resubmit_change_request_v1(
  p_actor_id uuid,
  p_change_request_id uuid,
  p_title text,
  p_description text,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_source public.brain_collaboration_branches%rowtype;
  v_main public.brain_collaboration_branches%rowtype;
  v_grant public.brain_collaboration_grants%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR
     p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 160 OR
     length(coalesce(p_description, '')) > 20000 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain change-request resubmission' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_request
  FROM public.brain_collaboration_change_requests
  WHERE id = p_change_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_request.created_by IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the original contributor can resubmit this proposal' USING ERRCODE = '42501';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = v_request.brain_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_source
  FROM public.brain_collaboration_branches
  WHERE id = v_request.source_branch_id
    AND brain_id = v_request.brain_id
    AND is_main IS FALSE
    AND created_by = p_actor_id
    AND state = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original contributor branch is unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_grant
  FROM public.brain_collaboration_grants
  WHERE id = v_source.grant_id
    AND brain_id = v_request.brain_id
    AND owner_id = v_owner
    AND collaborator_id = p_actor_id
    AND permission = 'contribute'
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_main
  FROM public.brain_collaboration_branches
  WHERE id = v_request.target_branch_id
    AND brain_id = v_request.brain_id
    AND is_main IS TRUE
    AND state = 'active'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Main repository branch is unavailable' USING ERRCODE = '55000';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws(
    '|',
    'resubmit_change_request',
    p_change_request_id::text,
    v_source.head_commit_id::text,
    btrim(p_title),
    coalesce(p_description, '')
  ));

  SELECT * INTO v_receipt
  FROM public.brain_collaboration_git_receipts
  WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'resubmit_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different resubmission' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_request.status <> 'changes_requested' THEN
    RAISE EXCEPTION 'Only proposals with requested changes can be resubmitted' USING ERRCODE = '55000';
  END IF;
  IF v_source.head_commit_id IS NULL OR
     v_source.head_commit_id IS NOT DISTINCT FROM v_request.source_commit_id THEN
    RAISE EXCEPTION 'Commit your requested revisions before resubmitting' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.brain_collaboration_commits
    WHERE id = v_source.head_commit_id
      AND brain_id = v_request.brain_id
      AND branch_id = v_source.id
  ) THEN
    RAISE EXCEPTION 'Latest contributor commit is unavailable' USING ERRCODE = '55000';
  END IF;

  IF v_main.head_commit_id IS DISTINCT FROM v_request.base_target_commit_id THEN
    UPDATE public.brain_collaboration_change_requests
    SET status = 'conflicted', reviewed_by = v_owner, reviewed_at = now(), updated_at = now()
    WHERE id = p_change_request_id;
    v_result := jsonb_build_object(
      'status', 'conflicted',
      'changeRequestId', p_change_request_id,
      'expectedTargetCommitId', v_request.base_target_commit_id,
      'currentTargetCommitId', v_main.head_commit_id,
      'replayed', false
    );
    INSERT INTO public.brain_collaboration_git_receipts(
      actor_id, operation_id, action, request_fingerprint, result
    ) VALUES (
      p_actor_id, p_operation_id, 'resubmit_change_request', v_fingerprint, v_result
    );
    RETURN v_result;
  END IF;

  UPDATE public.brain_collaboration_change_requests
  SET source_commit_id = v_source.head_commit_id,
      title = btrim(p_title),
      description = coalesce(p_description, ''),
      status = 'open',
      reviewed_by = NULL,
      reviewed_at = NULL,
      updated_at = now()
  WHERE id = p_change_request_id
  RETURNING * INTO v_request;

  v_result := jsonb_build_object(
    'changeRequestId', v_request.id,
    'status', v_request.status,
    'sourceCommitId', v_request.source_commit_id,
    'baseTargetCommitId', v_request.base_target_commit_id,
    'replayed', false
  );
  INSERT INTO public.brain_collaboration_git_receipts(
    actor_id, operation_id, action, request_fingerprint, result
  ) VALUES (
    p_actor_id, p_operation_id, 'resubmit_change_request', v_fingerprint, v_result
  );
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_review_comment_v1(
  p_actor_id uuid, p_change_request_id uuid, p_node_id text, p_body text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_allowed boolean := false;
  v_grant public.brain_collaboration_grants%rowtype;
  v_comment public.brain_collaboration_review_comments%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR p_body IS NULL OR
     length(btrim(p_body)) NOT BETWEEN 1 AND 10000 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid review comment' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests
    WHERE id = p_change_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id = v_owner THEN
    v_allowed := true;
  ELSE
    SELECT * INTO v_grant FROM public.brain_collaboration_grants
      WHERE brain_id = v_request.brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission IN ('comment', 'review', 'contribute') AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now()) FOR SHARE;
    v_allowed := FOUND;
  END IF;
  IF NOT v_allowed THEN RAISE EXCEPTION 'No permission to comment on this change request' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'review_comment', p_change_request_id::text, coalesce(p_node_id, ''), p_body));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'review_comment' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_request.status NOT IN ('open', 'changes_requested', 'conflicted') THEN
    RAISE EXCEPTION 'Change request is not open for discussion' USING ERRCODE = '55000';
  END IF;
  IF p_node_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.brain_collaboration_commits commit_row,
         jsonb_array_elements(commit_row.snapshot->'nodes') AS node(value)
    WHERE commit_row.id = v_request.source_commit_id
      AND node.value->>'id' = p_node_id
  ) THEN
    RAISE EXCEPTION 'Review comment node is not part of the proposed Brain snapshot' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.brain_collaboration_review_comments(change_request_id, author_id, node_id, body)
    VALUES (p_change_request_id, p_actor_id, p_node_id, btrim(p_body))
    RETURNING * INTO v_comment;
  v_result := jsonb_build_object('commentId', v_comment.id, 'changeRequestId', p_change_request_id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
    VALUES (p_actor_id, p_operation_id, 'review_comment', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_review_change_request_v1(
  p_actor_id uuid, p_change_request_id uuid, p_decision text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR p_operation_id IS NULL
    OR p_decision IS NULL OR p_decision NOT IN ('changes_requested', 'rejected') THEN
    RAISE EXCEPTION 'Invalid change request review' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests
    WHERE id = p_change_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Only the Brain owner can review a change request' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'review_change_request', p_change_request_id::text, p_decision));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'review_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;
  IF v_request.status NOT IN ('open', 'changes_requested', 'conflicted') THEN
    RAISE EXCEPTION 'Change request is not reviewable' USING ERRCODE = '55000';
  END IF;

  UPDATE public.brain_collaboration_change_requests
    SET status = p_decision, reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
    WHERE id = p_change_request_id;
  v_result := jsonb_build_object('changeRequestId', p_change_request_id, 'status', p_decision, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
    VALUES (p_actor_id, p_operation_id, 'review_change_request', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_merge_change_request_v1(
  p_actor_id uuid, p_change_request_id uuid, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_source public.brain_collaboration_commits%rowtype;
  v_target public.brain_collaboration_branches%rowtype;
  v_source_branch public.brain_collaboration_branches%rowtype;
  v_merge_commit public.brain_collaboration_commits%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
  v_node jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid change request merge' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests
    WHERE id = p_change_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Only the Brain owner can merge' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'merge_change_request', p_change_request_id::text));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'merge_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_request.status NOT IN ('open', 'changes_requested') THEN
    RAISE EXCEPTION 'Change request is not ready to merge' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_source_branch FROM public.brain_collaboration_branches
    WHERE id = v_request.source_branch_id AND brain_id = v_request.brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source branch not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_target FROM public.brain_collaboration_branches
    WHERE id = v_request.target_branch_id AND brain_id = v_request.brain_id
      AND is_main IS TRUE AND state = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Main target branch not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_source FROM public.brain_collaboration_commits WHERE id = v_request.source_commit_id;
  IF NOT FOUND OR v_source_branch.head_commit_id IS DISTINCT FROM v_source.id THEN
    RAISE EXCEPTION 'Source branch changed after this proposal was opened; refresh the change request' USING ERRCODE = '40001';
  END IF;
  IF v_target.head_commit_id IS DISTINCT FROM v_request.base_target_commit_id THEN
    UPDATE public.brain_collaboration_change_requests
      SET status = 'conflicted', reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
      WHERE id = p_change_request_id;
    v_result := jsonb_build_object(
      'status', 'conflicted',
      'changeRequestId', p_change_request_id,
      'expectedTargetCommitId', v_request.base_target_commit_id,
      'currentTargetCommitId', v_target.head_commit_id,
      'replayed', false
    );
    INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
      VALUES (p_actor_id, p_operation_id, 'merge_change_request', v_fingerprint, v_result);
    RETURN v_result;
  END IF;

  INSERT INTO public.brain_collaboration_commits (
    brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
  ) VALUES (
    v_request.brain_id, v_target.id, v_target.head_commit_id,
    v_source.author_id, p_actor_id, 'Merge: ' || v_request.title, v_source.snapshot
  ) RETURNING * INTO v_merge_commit;

  -- Apply the allowlisted snapshot to the canonical Brain atomically. Existing
  -- attachments are preserved only for unchanged node IDs; new nodes begin
  -- without attachments. All edges are set after all nodes exist.
  UPDATE public.brains
    SET title = v_merge_commit.snapshot->'brain'->>'title',
        category = v_merge_commit.snapshot->'brain'->>'category',
        description = v_merge_commit.snapshot->'brain'->>'description',
        root_node_id = v_merge_commit.snapshot->'brain'->>'root_node_id',
        updated_at = now()
    WHERE id = v_request.brain_id;

  DELETE FROM public.brain_nodes existing
    WHERE existing.brain_id = v_request.brain_id
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_merge_commit.snapshot->'nodes') proposed
        WHERE proposed->>'id' = existing.id
      );

  FOR v_node IN SELECT value FROM jsonb_array_elements(v_merge_commit.snapshot->'nodes') LOOP
    INSERT INTO public.brain_nodes (
      id, brain_id, node_type, question_text, result_text, next_steps,
      if_true_node_id, if_false_node_id, attachments, position
    ) VALUES (
      v_node->>'id', v_request.brain_id, v_node->>'node_type',
      v_node->>'question_text', v_node->>'result_text', v_node->>'next_steps',
      NULL, NULL, '[]'::jsonb, v_node->'position'
    )
    ON CONFLICT (id) DO UPDATE SET
      node_type = EXCLUDED.node_type,
      question_text = EXCLUDED.question_text,
      result_text = EXCLUDED.result_text,
      next_steps = EXCLUDED.next_steps,
      position = EXCLUDED.position
    WHERE brain_nodes.brain_id = EXCLUDED.brain_id;
  END LOOP;

  FOR v_node IN SELECT value FROM jsonb_array_elements(v_merge_commit.snapshot->'nodes') LOOP
    UPDATE public.brain_nodes SET
      if_true_node_id = v_node->>'if_true_node_id',
      if_false_node_id = v_node->>'if_false_node_id'
    WHERE id = v_node->>'id' AND brain_id = v_request.brain_id;
  END LOOP;

  UPDATE public.brain_collaboration_branches
    SET head_commit_id = v_merge_commit.id, updated_at = now()
    WHERE id = v_target.id;
  UPDATE public.brain_collaboration_change_requests
    SET status = 'merged', reviewed_by = p_actor_id, reviewed_at = now(),
        merged_commit_id = v_merge_commit.id, updated_at = now()
    WHERE id = p_change_request_id;
  UPDATE public.brain_collaboration_branches
    SET state = 'merged', updated_at = now()
    WHERE id = v_source_branch.id;

  v_result := jsonb_build_object('status', 'merged', 'changeRequestId', p_change_request_id, 'commitId', v_merge_commit.id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
    VALUES (p_actor_id, p_operation_id, 'merge_change_request', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_list_change_requests_v1(
  p_actor_id uuid, p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_allowed boolean := false;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' THEN
    RAISE EXCEPTION 'Invalid change request list' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id = v_owner THEN
    v_allowed := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.brain_collaboration_grants
      WHERE brain_id = p_brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission IN ('comment', 'contribute', 'review') AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now())
    ) INTO v_allowed;
  END IF;
  IF NOT v_allowed THEN RAISE EXCEPTION 'No permission to list Brain change requests' USING ERRCODE = '42501'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', cr.id,
    'brainId', cr.brain_id,
    'title', cr.title,
    'description', cr.description,
    'status', cr.status,
    'sourceBranchId', cr.source_branch_id,
    'sourceBranchName', source_branch.name,
    'targetBranchId', cr.target_branch_id,
    'sourceCommitId', cr.source_commit_id,
    'baseTargetCommitId', cr.base_target_commit_id,
    'createdBy', cr.created_by,
    'createdAt', cr.created_at,
    'updatedAt', cr.updated_at,
    'reviewedBy', cr.reviewed_by,
    'reviewedAt', cr.reviewed_at
  ) ORDER BY cr.created_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.brain_collaboration_change_requests cr
  JOIN public.brain_collaboration_branches source_branch ON source_branch.id = cr.source_branch_id
  WHERE cr.brain_id = p_brain_id
    AND (p_actor_id = v_owner OR EXISTS (
      SELECT 1 FROM public.brain_collaboration_grants g
      WHERE g.brain_id = p_brain_id AND g.owner_id = v_owner AND g.collaborator_id = p_actor_id
        AND g.permission IN ('comment', 'contribute', 'review') AND g.status = 'active'
        AND (g.expires_at IS NULL OR g.expires_at > now())
    ));
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_get_change_request_v1(
  p_actor_id uuid, p_change_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_allowed boolean := false;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid change request read' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests WHERE id = p_change_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id = v_owner THEN
    v_allowed := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.brain_collaboration_grants
      WHERE brain_id = v_request.brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission IN ('comment', 'contribute', 'review') AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now())
    ) INTO v_allowed;
  END IF;
  IF NOT v_allowed THEN RAISE EXCEPTION 'No permission to read this change request' USING ERRCODE = '42501'; END IF;

  SELECT jsonb_build_object(
    'request', jsonb_build_object(
      'id', r.id,
      'brainId', r.brain_id,
      'title', r.title,
      'description', r.description,
      'status', r.status,
      'sourceBranchId', r.source_branch_id,
      'sourceBranchName', source_branch.name,
      'targetBranchId', r.target_branch_id,
      'sourceCommitId', r.source_commit_id,
      'baseTargetCommitId', r.base_target_commit_id,
      'createdBy', r.created_by,
      'createdAt', r.created_at,
      'reviewedBy', r.reviewed_by,
      'reviewedAt', r.reviewed_at
    ),
    'baseSnapshot', base_commit.snapshot,
    'proposedSnapshot', source_commit.snapshot,
    'comments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'authorId', c.author_id, 'nodeId', c.node_id,
        'body', c.body, 'createdAt', c.created_at, 'resolvedAt', c.resolved_at
      ) ORDER BY c.created_at)
      FROM public.brain_collaboration_review_comments c
      WHERE c.change_request_id = r.id
    ), '[]'::jsonb)
  ) INTO v_result
  FROM public.brain_collaboration_change_requests r
  JOIN public.brain_collaboration_branches source_branch ON source_branch.id = r.source_branch_id
  JOIN public.brain_collaboration_commits source_commit ON source_commit.id = r.source_commit_id
  LEFT JOIN public.brain_collaboration_commits base_commit ON base_commit.id = r.base_target_commit_id
  WHERE r.id = p_change_request_id;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_read_branch_v1(
  p_actor_id uuid, p_brain_id text, p_branch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_branch public.brain_collaboration_branches%rowtype;
  v_grant public.brain_collaboration_grants%rowtype;
  v_commit public.brain_collaboration_commits%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_branch_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain branch read' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_branch FROM public.brain_collaboration_branches
    WHERE id = p_branch_id AND brain_id = p_brain_id AND state <> 'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = 'P0002'; END IF;

  IF p_actor_id <> v_owner THEN
    SELECT * INTO v_grant FROM public.brain_collaboration_grants
      WHERE brain_id = p_brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND status = 'active' AND (expires_at IS NULL OR expires_at > now())
        AND (
          (v_branch.is_main IS TRUE AND permission IN ('view', 'comment', 'contribute', 'review'))
          OR (v_branch.is_main IS FALSE AND permission IN ('contribute', 'review')
              AND (v_branch.created_by = p_actor_id OR permission = 'review'))
        )
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No permission to read this branch' USING ERRCODE = '42501'; END IF;
  END IF;

  SELECT * INTO v_commit FROM public.brain_collaboration_commits WHERE id = v_branch.head_commit_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch has no commit' USING ERRCODE = '55000'; END IF;

  v_result := jsonb_build_object(
    'branch', jsonb_build_object(
      'id', v_branch.id, 'brainId', v_branch.brain_id,
      'name', v_branch.name, 'isMain', v_branch.is_main,
      'state', v_branch.state, 'createdBy', v_branch.created_by,
      'baseCommitId', v_branch.base_commit_id, 'headCommitId', v_branch.head_commit_id
    ),
    'commit', jsonb_build_object(
      'id', v_commit.id, 'parentCommitId', v_commit.parent_commit_id,
      'authorId', v_commit.author_id, 'committedBy', v_commit.committed_by,
      'message', v_commit.message, 'createdAt', v_commit.created_at,
      'snapshot', v_commit.snapshot
    )
  );
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_list_branches_v1(
  p_actor_id uuid, p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_permission text;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' THEN
    RAISE EXCEPTION 'Invalid Brain branch list' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_actor_id <> v_owner THEN
    SELECT permission INTO v_permission
    FROM public.brain_collaboration_grants
    WHERE brain_id = p_brain_id
      AND owner_id = v_owner
      AND collaborator_id = p_actor_id
      AND status = 'active'
      AND (expires_at IS NULL OR expires_at > now())
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Active Brain collaboration grant required' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id,
    'brainId', b.brain_id,
    'name', b.name,
    'isMain', b.is_main,
    'state', b.state,
    'createdBy', b.created_by,
    'baseCommitId', b.base_commit_id,
    'headCommitId', b.head_commit_id
  ) ORDER BY b.is_main DESC, b.created_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.brain_collaboration_branches b
  WHERE b.brain_id = p_brain_id
    AND b.state <> 'closed'
    AND (
      p_actor_id = v_owner
      OR (
        b.is_main IS TRUE
        AND v_permission IN ('view', 'comment', 'contribute', 'review')
      )
      OR (
        b.is_main IS FALSE
        AND (
          (b.created_by = p_actor_id AND v_permission = 'contribute')
          OR v_permission = 'review'
        )
      )
    );

  RETURN v_result;
END;
$$;

-- Browser roles cannot call SECURITY DEFINER functions or touch tables. The
-- API server first verifies the Supabase Auth token, derives actor UUID from
-- that session, then calls these RPCs with the service role.
REVOKE ALL ON FUNCTION public.brain_collaboration_snapshot_live_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_validate_snapshot_v1(text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_sync_main_snapshot_v1(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_init_repository_v1(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_create_branch_v1(uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_append_commit_v1(uuid,text,uuid,uuid,text,jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_open_change_request_v1(uuid,text,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_resubmit_change_request_v1(uuid,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_review_comment_v1(uuid,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_review_change_request_v1(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_merge_change_request_v1(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_list_change_requests_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_get_change_request_v1(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_read_branch_v1(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_list_branches_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;


GRANT EXECUTE ON FUNCTION public.brain_collaboration_sync_main_snapshot_v1(uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_init_repository_v1(uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_create_branch_v1(uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_append_commit_v1(uuid,text,uuid,uuid,text,jsonb,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_open_change_request_v1(uuid,text,uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_resubmit_change_request_v1(uuid,uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_review_comment_v1(uuid,uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_review_change_request_v1(uuid,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_merge_change_request_v1(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_list_change_requests_v1(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_get_change_request_v1(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_read_branch_v1(uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_list_branches_v1(uuid,text) TO service_role;



     OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid main snapshot sync request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF v_owner IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the Brain owner can sync the main repository' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_snapshot := public.brain_collaboration_validate_snapshot_v1(
    p_brain_id,
    public.brain_collaboration_snapshot_live_v1(p_brain_id)
  );
  v_fingerprint := md5(concat_ws('|', 'sync_main_snapshot', p_brain_id, v_snapshot::text));

  SELECT * INTO v_receipt
  FROM public.brain_collaboration_git_receipts
  WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'sync_main_snapshot' OR
       v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different main snapshot' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  SELECT * INTO v_main
  FROM public.brain_collaboration_branches
  WHERE brain_id = p_brain_id AND is_main IS TRUE AND state = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Initialize the main repository before syncing its snapshot' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_head
  FROM public.brain_collaboration_commits
  WHERE id = v_main.head_commit_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Main repository has no current commit' USING ERRCODE = '55000';
  END IF;

  IF v_head.snapshot IS NOT DISTINCT FROM v_snapshot THEN
    v_result := jsonb_build_object(
      'status', 'unchanged',
      'brainId', p_brain_id,
      'branchId', v_main.id,
      'commitId', v_head.id,
      'conflictedRequests', 0,
      'replayed', false
    );
  ELSE
    INSERT INTO public.brain_collaboration_commits (
      brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
    ) VALUES (
      p_brain_id, v_main.id, v_main.head_commit_id, p_actor_id, p_actor_id,
      'Owner sync: update main Brain snapshot', v_snapshot
    ) RETURNING * INTO v_commit;

    UPDATE public.brain_collaboration_branches
    SET head_commit_id = v_commit.id, updated_at = now()
    WHERE id = v_main.id;

    UPDATE public.brain_collaboration_change_requests
    SET status = 'conflicted', reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
    WHERE brain_id = p_brain_id AND target_branch_id = v_main.id
      AND status IN ('open', 'changes_requested');
    GET DIAGNOSTICS v_conflicted = ROW_COUNT;

    v_result := jsonb_build_object(
      'status', 'updated',
      'brainId', p_brain_id,
      'branchId', v_main.id,
      'previousCommitId', v_head.id,
      'commitId', v_commit.id,
      'conflictedRequests', v_conflicted,
      'replayed', false
    );
  END IF;

  INSERT INTO public.brain_collaboration_git_receipts(
    actor_id, operation_id, action, request_fingerprint, result
  ) VALUES (
    p_actor_id, p_operation_id, 'sync_main_snapshot', v_fingerprint, v_result
  );
  RETURN v_result;
END;$
$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_create_branch_v1(
  p_actor_id uuid, p_brain_id text, p_name text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_main public.brain_collaboration_branches%rowtype;
  v_branch public.brain_collaboration_branches%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' OR
     p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 80 OR
     btrim(p_name) = 'main' OR btrim(p_name) !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$' OR
     position('..' in btrim(p_name)) > 0 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain branch request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_grant FROM public.brain_collaboration_grants
    WHERE brain_id = p_brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
      AND permission = 'contribute' AND status = 'active'
      AND (expires_at IS NULL OR expires_at > now())
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'create_branch', p_brain_id, btrim(p_name)));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'create_branch' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  SELECT * INTO v_main FROM public.brain_collaboration_branches
    WHERE brain_id = p_brain_id AND is_main IS TRUE AND state = 'active' FOR UPDATE;
  IF NOT FOUND OR v_main.head_commit_id IS NULL THEN
    RAISE EXCEPTION 'Owner has not initialized the Brain repository' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.brain_collaboration_branches (
    brain_id, owner_id, created_by, grant_id, name, is_main, state, base_commit_id, head_commit_id
  ) VALUES (
    p_brain_id, v_owner, p_actor_id, v_grant.id, btrim(p_name), false, 'active',
    v_main.head_commit_id, v_main.head_commit_id
  ) RETURNING * INTO v_branch;

  v_result := jsonb_build_object(
    'branchId', v_branch.id, 'brainId', v_branch.brain_id, 'name', v_branch.name,
    'baseCommitId', v_branch.base_commit_id, 'headCommitId', v_branch.head_commit_id, 'replayed', false
  );
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'create_branch', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_append_commit_v1(
  p_actor_id uuid, p_brain_id text, p_branch_id uuid, p_expected_head_commit_id uuid,
  p_message text, p_snapshot jsonb, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_branch public.brain_collaboration_branches%rowtype;
  v_grant public.brain_collaboration_grants%rowtype;
  v_snapshot jsonb;
  v_commit public.brain_collaboration_commits%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_branch_id IS NULL OR
     p_expected_head_commit_id IS NULL OR p_operation_id IS NULL OR
     p_message IS NULL OR length(btrim(p_message)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid Brain commit request' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_branch FROM public.brain_collaboration_branches
    WHERE id = p_branch_id AND brain_id = p_brain_id AND state = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active branch not found' USING ERRCODE = 'P0002'; END IF;

  IF v_branch.is_main IS TRUE THEN
    IF p_actor_id IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Only the owner can commit to main' USING ERRCODE = '42501'; END IF;
  ELSE
    IF v_branch.created_by IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'Only the branch contributor can commit to this branch' USING ERRCODE = '42501'; END IF;
    SELECT * INTO v_grant FROM public.brain_collaboration_grants
      WHERE id = v_branch.grant_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission = 'contribute' AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now())
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501'; END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'append_commit', p_brain_id, p_branch_id::text, p_expected_head_commit_id::text, p_message, coalesce(p_snapshot::text, 'null')));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'append_commit' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_branch.head_commit_id IS DISTINCT FROM p_expected_head_commit_id THEN
    RETURN jsonb_build_object('status', 'conflict', 'expectedHeadCommitId', p_expected_head_commit_id, 'currentHeadCommitId', v_branch.head_commit_id);
  END IF;

  v_snapshot := public.brain_collaboration_validate_snapshot_v1(p_brain_id, p_snapshot);
  INSERT INTO public.brain_collaboration_commits (
    brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
  ) VALUES (
    p_brain_id, p_branch_id, v_branch.head_commit_id, p_actor_id, p_actor_id, btrim(p_message), v_snapshot
  ) RETURNING * INTO v_commit;

  UPDATE public.brain_collaboration_branches
    SET head_commit_id = v_commit.id, updated_at = now()
    WHERE id = p_branch_id;

  v_result := jsonb_build_object('status', 'committed', 'commitId', v_commit.id, 'branchId', p_branch_id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'append_commit', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_open_change_request_v1(
  p_actor_id uuid, p_brain_id text, p_source_branch_id uuid,
  p_title text, p_description text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_grant public.brain_collaboration_grants%rowtype;
  v_source public.brain_collaboration_branches%rowtype;
  v_main public.brain_collaboration_branches%rowtype;
  v_request public.brain_collaboration_change_requests%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_source_branch_id IS NULL OR
     p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 160 OR
     length(coalesce(p_description, '')) > 20000 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain change request' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_source FROM public.brain_collaboration_branches
    WHERE id = p_source_branch_id AND brain_id = p_brain_id AND is_main IS FALSE
      AND created_by = p_actor_id AND state = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contributor branch not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_grant FROM public.brain_collaboration_grants
    WHERE id = v_source.grant_id AND owner_id = v_owner AND collaborator_id = p_actor_id
      AND permission = 'contribute' AND status = 'active'
      AND (expires_at IS NULL OR expires_at > now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_main FROM public.brain_collaboration_branches
    WHERE brain_id = p_brain_id AND is_main IS TRUE AND state = 'active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Main repository branch not found' USING ERRCODE = '55000'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'open_change_request', p_brain_id, p_source_branch_id::text, btrim(p_title), coalesce(p_description, '')));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'open_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_source.head_commit_id IS NULL THEN RAISE EXCEPTION 'Source branch has no commit' USING ERRCODE = '55000'; END IF;
  IF v_source.head_commit_id IS NOT DISTINCT FROM v_source.base_commit_id THEN
    RAISE EXCEPTION 'Contributor branch has no committed changes to review' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.brain_collaboration_change_requests (
    brain_id, source_branch_id, target_branch_id, source_commit_id, base_target_commit_id,
    created_by, title, description, status
  ) VALUES (
    p_brain_id, p_source_branch_id, v_main.id, v_source.head_commit_id, v_source.base_commit_id,
    p_actor_id, btrim(p_title), coalesce(p_description, ''), 'open'
  ) RETURNING * INTO v_request;

  v_result := jsonb_build_object('changeRequestId', v_request.id, 'status', v_request.status, 'sourceCommitId', v_request.source_commit_id, 'baseTargetCommitId', v_request.base_target_commit_id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
  VALUES (p_actor_id, p_operation_id, 'open_change_request', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_resubmit_change_request_v1(
  p_actor_id uuid,
  p_change_request_id uuid,
  p_title text,
  p_description text,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_source public.brain_collaboration_branches%rowtype;
  v_main public.brain_collaboration_branches%rowtype;
  v_grant public.brain_collaboration_grants%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR
     p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 160 OR
     length(coalesce(p_description, '')) > 20000 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain change-request resubmission' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_request
  FROM public.brain_collaboration_change_requests
  WHERE id = p_change_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_request.created_by IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only the original contributor can resubmit this proposal' USING ERRCODE = '42501';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = v_request.brain_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_source
  FROM public.brain_collaboration_branches
  WHERE id = v_request.source_branch_id
    AND brain_id = v_request.brain_id
    AND is_main IS FALSE
    AND created_by = p_actor_id
    AND state = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original contributor branch is unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_grant
  FROM public.brain_collaboration_grants
  WHERE id = v_source.grant_id
    AND brain_id = v_request.brain_id
    AND owner_id = v_owner
    AND collaborator_id = p_actor_id
    AND permission = 'contribute'
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active contribute permission required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_main
  FROM public.brain_collaboration_branches
  WHERE id = v_request.target_branch_id
    AND brain_id = v_request.brain_id
    AND is_main IS TRUE
    AND state = 'active'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Main repository branch is unavailable' USING ERRCODE = '55000';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws(
    '|',
    'resubmit_change_request',
    p_change_request_id::text,
    v_source.head_commit_id::text,
    btrim(p_title),
    coalesce(p_description, '')
  ));

  SELECT * INTO v_receipt
  FROM public.brain_collaboration_git_receipts
  WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'resubmit_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different resubmission' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_request.status <> 'changes_requested' THEN
    RAISE EXCEPTION 'Only proposals with requested changes can be resubmitted' USING ERRCODE = '55000';
  END IF;
  IF v_source.head_commit_id IS NULL OR
     v_source.head_commit_id IS NOT DISTINCT FROM v_request.source_commit_id THEN
    RAISE EXCEPTION 'Commit your requested revisions before resubmitting' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.brain_collaboration_commits
    WHERE id = v_source.head_commit_id
      AND brain_id = v_request.brain_id
      AND branch_id = v_source.id
  ) THEN
    RAISE EXCEPTION 'Latest contributor commit is unavailable' USING ERRCODE = '55000';
  END IF;

  IF v_main.head_commit_id IS DISTINCT FROM v_request.base_target_commit_id THEN
    UPDATE public.brain_collaboration_change_requests
    SET status = 'conflicted', reviewed_by = v_owner, reviewed_at = now(), updated_at = now()
    WHERE id = p_change_request_id;
    v_result := jsonb_build_object(
      'status', 'conflicted',
      'changeRequestId', p_change_request_id,
      'expectedTargetCommitId', v_request.base_target_commit_id,
      'currentTargetCommitId', v_main.head_commit_id,
      'replayed', false
    );
    INSERT INTO public.brain_collaboration_git_receipts(
      actor_id, operation_id, action, request_fingerprint, result
    ) VALUES (
      p_actor_id, p_operation_id, 'resubmit_change_request', v_fingerprint, v_result
    );
    RETURN v_result;
  END IF;

  UPDATE public.brain_collaboration_change_requests
  SET source_commit_id = v_source.head_commit_id,
      title = btrim(p_title),
      description = coalesce(p_description, ''),
      status = 'open',
      reviewed_by = NULL,
      reviewed_at = NULL,
      updated_at = now()
  WHERE id = p_change_request_id
  RETURNING * INTO v_request;

  v_result := jsonb_build_object(
    'changeRequestId', v_request.id,
    'status', v_request.status,
    'sourceCommitId', v_request.source_commit_id,
    'baseTargetCommitId', v_request.base_target_commit_id,
    'replayed', false
  );
  INSERT INTO public.brain_collaboration_git_receipts(
    actor_id, operation_id, action, request_fingerprint, result
  ) VALUES (
    p_actor_id, p_operation_id, 'resubmit_change_request', v_fingerprint, v_result
  );
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_review_comment_v1(
  p_actor_id uuid, p_change_request_id uuid, p_node_id text, p_body text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_allowed boolean := false;
  v_grant public.brain_collaboration_grants%rowtype;
  v_comment public.brain_collaboration_review_comments%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR p_body IS NULL OR
     length(btrim(p_body)) NOT BETWEEN 1 AND 10000 OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid review comment' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests
    WHERE id = p_change_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id = v_owner THEN
    v_allowed := true;
  ELSE
    SELECT * INTO v_grant FROM public.brain_collaboration_grants
      WHERE brain_id = v_request.brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission IN ('comment', 'review', 'contribute') AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now()) FOR SHARE;
    v_allowed := FOUND;
  END IF;
  IF NOT v_allowed THEN RAISE EXCEPTION 'No permission to comment on this change request' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'review_comment', p_change_request_id::text, coalesce(p_node_id, ''), p_body));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'review_comment' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_request.status NOT IN ('open', 'changes_requested', 'conflicted') THEN
    RAISE EXCEPTION 'Change request is not open for discussion' USING ERRCODE = '55000';
  END IF;
  IF p_node_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.brain_collaboration_commits commit_row,
         jsonb_array_elements(commit_row.snapshot->'nodes') AS node(value)
    WHERE commit_row.id = v_request.source_commit_id
      AND node.value->>'id' = p_node_id
  ) THEN
    RAISE EXCEPTION 'Review comment node is not part of the proposed Brain snapshot' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.brain_collaboration_review_comments(change_request_id, author_id, node_id, body)
    VALUES (p_change_request_id, p_actor_id, p_node_id, btrim(p_body))
    RETURNING * INTO v_comment;
  v_result := jsonb_build_object('commentId', v_comment.id, 'changeRequestId', p_change_request_id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
    VALUES (p_actor_id, p_operation_id, 'review_comment', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_review_change_request_v1(
  p_actor_id uuid, p_change_request_id uuid, p_decision text, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR p_operation_id IS NULL
    OR p_decision IS NULL OR p_decision NOT IN ('changes_requested', 'rejected') THEN
    RAISE EXCEPTION 'Invalid change request review' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests
    WHERE id = p_change_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Only the Brain owner can review a change request' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'review_change_request', p_change_request_id::text, p_decision));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'review_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;
  IF v_request.status NOT IN ('open', 'changes_requested', 'conflicted') THEN
    RAISE EXCEPTION 'Change request is not reviewable' USING ERRCODE = '55000';
  END IF;

  UPDATE public.brain_collaboration_change_requests
    SET status = p_decision, reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
    WHERE id = p_change_request_id;
  v_result := jsonb_build_object('changeRequestId', p_change_request_id, 'status', p_decision, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
    VALUES (p_actor_id, p_operation_id, 'review_change_request', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_merge_change_request_v1(
  p_actor_id uuid, p_change_request_id uuid, p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_source public.brain_collaboration_commits%rowtype;
  v_target public.brain_collaboration_branches%rowtype;
  v_source_branch public.brain_collaboration_branches%rowtype;
  v_merge_commit public.brain_collaboration_commits%rowtype;
  v_fingerprint text;
  v_receipt public.brain_collaboration_git_receipts%rowtype;
  v_result jsonb;
  v_node jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid change request merge' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests
    WHERE id = p_change_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Only the Brain owner can merge' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text || ':' || p_operation_id::text, 0));
  v_fingerprint := md5(concat_ws('|', 'merge_change_request', p_change_request_id::text));
  SELECT * INTO v_receipt FROM public.brain_collaboration_git_receipts
    WHERE actor_id = p_actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.action <> 'merge_change_request' OR v_receipt.request_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Operation ID reused with different request' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_set(v_receipt.result, '{replayed}', 'true'::jsonb, true);
  END IF;

  IF v_request.status NOT IN ('open', 'changes_requested') THEN
    RAISE EXCEPTION 'Change request is not ready to merge' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_source_branch FROM public.brain_collaboration_branches
    WHERE id = v_request.source_branch_id AND brain_id = v_request.brain_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source branch not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_target FROM public.brain_collaboration_branches
    WHERE id = v_request.target_branch_id AND brain_id = v_request.brain_id
      AND is_main IS TRUE AND state = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Main target branch not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_source FROM public.brain_collaboration_commits WHERE id = v_request.source_commit_id;
  IF NOT FOUND OR v_source_branch.head_commit_id IS DISTINCT FROM v_source.id THEN
    RAISE EXCEPTION 'Source branch changed after this proposal was opened; refresh the change request' USING ERRCODE = '40001';
  END IF;
  IF v_target.head_commit_id IS DISTINCT FROM v_request.base_target_commit_id THEN
    UPDATE public.brain_collaboration_change_requests
      SET status = 'conflicted', reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
      WHERE id = p_change_request_id;
    v_result := jsonb_build_object(
      'status', 'conflicted',
      'changeRequestId', p_change_request_id,
      'expectedTargetCommitId', v_request.base_target_commit_id,
      'currentTargetCommitId', v_target.head_commit_id,
      'replayed', false
    );
    INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
      VALUES (p_actor_id, p_operation_id, 'merge_change_request', v_fingerprint, v_result);
    RETURN v_result;
  END IF;

  INSERT INTO public.brain_collaboration_commits (
    brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot
  ) VALUES (
    v_request.brain_id, v_target.id, v_target.head_commit_id,
    v_source.author_id, p_actor_id, 'Merge: ' || v_request.title, v_source.snapshot
  ) RETURNING * INTO v_merge_commit;

  -- Apply the allowlisted snapshot to the canonical Brain atomically. Existing
  -- attachments are preserved only for unchanged node IDs; new nodes begin
  -- without attachments. All edges are set after all nodes exist.
  UPDATE public.brains
    SET title = v_merge_commit.snapshot->'brain'->>'title',
        category = v_merge_commit.snapshot->'brain'->>'category',
        description = v_merge_commit.snapshot->'brain'->>'description',
        root_node_id = v_merge_commit.snapshot->'brain'->>'root_node_id',
        updated_at = now()
    WHERE id = v_request.brain_id;

  DELETE FROM public.brain_nodes existing
    WHERE existing.brain_id = v_request.brain_id
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_merge_commit.snapshot->'nodes') proposed
        WHERE proposed->>'id' = existing.id
      );

  FOR v_node IN SELECT value FROM jsonb_array_elements(v_merge_commit.snapshot->'nodes') LOOP
    INSERT INTO public.brain_nodes (
      id, brain_id, node_type, question_text, result_text, next_steps,
      if_true_node_id, if_false_node_id, attachments, position
    ) VALUES (
      v_node->>'id', v_request.brain_id, v_node->>'node_type',
      v_node->>'question_text', v_node->>'result_text', v_node->>'next_steps',
      NULL, NULL, '[]'::jsonb, v_node->'position'
    )
    ON CONFLICT (id) DO UPDATE SET
      node_type = EXCLUDED.node_type,
      question_text = EXCLUDED.question_text,
      result_text = EXCLUDED.result_text,
      next_steps = EXCLUDED.next_steps,
      position = EXCLUDED.position
    WHERE brain_nodes.brain_id = EXCLUDED.brain_id;
  END LOOP;

  FOR v_node IN SELECT value FROM jsonb_array_elements(v_merge_commit.snapshot->'nodes') LOOP
    UPDATE public.brain_nodes SET
      if_true_node_id = v_node->>'if_true_node_id',
      if_false_node_id = v_node->>'if_false_node_id'
    WHERE id = v_node->>'id' AND brain_id = v_request.brain_id;
  END LOOP;

  UPDATE public.brain_collaboration_branches
    SET head_commit_id = v_merge_commit.id, updated_at = now()
    WHERE id = v_target.id;
  UPDATE public.brain_collaboration_change_requests
    SET status = 'merged', reviewed_by = p_actor_id, reviewed_at = now(),
        merged_commit_id = v_merge_commit.id, updated_at = now()
    WHERE id = p_change_request_id;
  UPDATE public.brain_collaboration_branches
    SET state = 'merged', updated_at = now()
    WHERE id = v_source_branch.id;

  v_result := jsonb_build_object('status', 'merged', 'changeRequestId', p_change_request_id, 'commitId', v_merge_commit.id, 'replayed', false);
  INSERT INTO public.brain_collaboration_git_receipts(actor_id, operation_id, action, request_fingerprint, result)
    VALUES (p_actor_id, p_operation_id, 'merge_change_request', v_fingerprint, v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_list_change_requests_v1(
  p_actor_id uuid, p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_allowed boolean := false;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' THEN
    RAISE EXCEPTION 'Invalid change request list' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id = v_owner THEN
    v_allowed := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.brain_collaboration_grants
      WHERE brain_id = p_brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission IN ('comment', 'contribute', 'review') AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now())
    ) INTO v_allowed;
  END IF;
  IF NOT v_allowed THEN RAISE EXCEPTION 'No permission to list Brain change requests' USING ERRCODE = '42501'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', cr.id,
    'brainId', cr.brain_id,
    'title', cr.title,
    'description', cr.description,
    'status', cr.status,
    'sourceBranchId', cr.source_branch_id,
    'sourceBranchName', source_branch.name,
    'targetBranchId', cr.target_branch_id,
    'sourceCommitId', cr.source_commit_id,
    'baseTargetCommitId', cr.base_target_commit_id,
    'createdBy', cr.created_by,
    'createdAt', cr.created_at,
    'updatedAt', cr.updated_at,
    'reviewedBy', cr.reviewed_by,
    'reviewedAt', cr.reviewed_at
  ) ORDER BY cr.created_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.brain_collaboration_change_requests cr
  JOIN public.brain_collaboration_branches source_branch ON source_branch.id = cr.source_branch_id
  WHERE cr.brain_id = p_brain_id
    AND (p_actor_id = v_owner OR EXISTS (
      SELECT 1 FROM public.brain_collaboration_grants g
      WHERE g.brain_id = p_brain_id AND g.owner_id = v_owner AND g.collaborator_id = p_actor_id
        AND g.permission IN ('comment', 'contribute', 'review') AND g.status = 'active'
        AND (g.expires_at IS NULL OR g.expires_at > now())
    ));
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_get_change_request_v1(
  p_actor_id uuid, p_change_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request public.brain_collaboration_change_requests%rowtype;
  v_owner uuid;
  v_allowed boolean := false;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_change_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid change request read' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.brain_collaboration_change_requests WHERE id = p_change_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002'; END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = v_request.brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  IF p_actor_id = v_owner THEN
    v_allowed := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.brain_collaboration_grants
      WHERE brain_id = v_request.brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND permission IN ('comment', 'contribute', 'review') AND status = 'active'
        AND (expires_at IS NULL OR expires_at > now())
    ) INTO v_allowed;
  END IF;
  IF NOT v_allowed THEN RAISE EXCEPTION 'No permission to read this change request' USING ERRCODE = '42501'; END IF;

  SELECT jsonb_build_object(
    'request', jsonb_build_object(
      'id', r.id,
      'brainId', r.brain_id,
      'title', r.title,
      'description', r.description,
      'status', r.status,
      'sourceBranchId', r.source_branch_id,
      'sourceBranchName', source_branch.name,
      'targetBranchId', r.target_branch_id,
      'sourceCommitId', r.source_commit_id,
      'baseTargetCommitId', r.base_target_commit_id,
      'createdBy', r.created_by,
      'createdAt', r.created_at,
      'reviewedBy', r.reviewed_by,
      'reviewedAt', r.reviewed_at
    ),
    'baseSnapshot', base_commit.snapshot,
    'proposedSnapshot', source_commit.snapshot,
    'comments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'authorId', c.author_id, 'nodeId', c.node_id,
        'body', c.body, 'createdAt', c.created_at, 'resolvedAt', c.resolved_at
      ) ORDER BY c.created_at)
      FROM public.brain_collaboration_review_comments c
      WHERE c.change_request_id = r.id
    ), '[]'::jsonb)
  ) INTO v_result
  FROM public.brain_collaboration_change_requests r
  JOIN public.brain_collaboration_branches source_branch ON source_branch.id = r.source_branch_id
  JOIN public.brain_collaboration_commits source_commit ON source_commit.id = r.source_commit_id
  LEFT JOIN public.brain_collaboration_commits base_commit ON base_commit.id = r.base_target_commit_id
  WHERE r.id = p_change_request_id;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_read_branch_v1(
  p_actor_id uuid, p_brain_id text, p_branch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_branch public.brain_collaboration_branches%rowtype;
  v_grant public.brain_collaboration_grants%rowtype;
  v_commit public.brain_collaboration_commits%rowtype;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_branch_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Brain branch read' USING ERRCODE = '22023';
  END IF;
  SELECT author_id INTO v_owner FROM public.brains WHERE id = p_brain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_branch FROM public.brain_collaboration_branches
    WHERE id = p_branch_id AND brain_id = p_brain_id AND state <> 'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = 'P0002'; END IF;

  IF p_actor_id <> v_owner THEN
    SELECT * INTO v_grant FROM public.brain_collaboration_grants
      WHERE brain_id = p_brain_id AND owner_id = v_owner AND collaborator_id = p_actor_id
        AND status = 'active' AND (expires_at IS NULL OR expires_at > now())
        AND (
          (v_branch.is_main IS TRUE AND permission IN ('view', 'comment', 'contribute', 'review'))
          OR (v_branch.is_main IS FALSE AND permission IN ('contribute', 'review')
              AND (v_branch.created_by = p_actor_id OR permission = 'review'))
        )
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No permission to read this branch' USING ERRCODE = '42501'; END IF;
  END IF;

  SELECT * INTO v_commit FROM public.brain_collaboration_commits WHERE id = v_branch.head_commit_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch has no commit' USING ERRCODE = '55000'; END IF;

  v_result := jsonb_build_object(
    'branch', jsonb_build_object(
      'id', v_branch.id, 'brainId', v_branch.brain_id,
      'name', v_branch.name, 'isMain', v_branch.is_main,
      'state', v_branch.state, 'createdBy', v_branch.created_by,
      'baseCommitId', v_branch.base_commit_id, 'headCommitId', v_branch.head_commit_id
    ),
    'commit', jsonb_build_object(
      'id', v_commit.id, 'parentCommitId', v_commit.parent_commit_id,
      'authorId', v_commit.author_id, 'committedBy', v_commit.committed_by,
      'message', v_commit.message, 'createdAt', v_commit.created_at,
      'snapshot', v_commit.snapshot
    )
  );
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.brain_collaboration_list_branches_v1(
  p_actor_id uuid, p_brain_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid;
  v_permission text;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_brain_id IS NULL OR p_brain_id = '' THEN
    RAISE EXCEPTION 'Invalid Brain branch list' USING ERRCODE = '22023';
  END IF;

  SELECT author_id INTO v_owner
  FROM public.brains
  WHERE id = p_brain_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brain not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_actor_id <> v_owner THEN
    SELECT permission INTO v_permission
    FROM public.brain_collaboration_grants
    WHERE brain_id = p_brain_id
      AND owner_id = v_owner
      AND collaborator_id = p_actor_id
      AND status = 'active'
      AND (expires_at IS NULL OR expires_at > now())
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Active Brain collaboration grant required' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id,
    'brainId', b.brain_id,
    'name', b.name,
    'isMain', b.is_main,
    'state', b.state,
    'createdBy', b.created_by,
    'baseCommitId', b.base_commit_id,
    'headCommitId', b.head_commit_id
  ) ORDER BY b.is_main DESC, b.created_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.brain_collaboration_branches b
  WHERE b.brain_id = p_brain_id
    AND b.state <> 'closed'
    AND (
      p_actor_id = v_owner
      OR (
        b.is_main IS TRUE
        AND v_permission IN ('view', 'comment', 'contribute', 'review')
      )
      OR (
        b.is_main IS FALSE
        AND (
          (b.created_by = p_actor_id AND v_permission = 'contribute')
          OR v_permission = 'review'
        )
      )
    );

  RETURN v_result;
END;
$$;

-- Browser roles cannot call SECURITY DEFINER functions or touch tables. The
-- API server first verifies the Supabase Auth token, derives actor UUID from
-- that session, then calls these RPCs with the service role.
REVOKE ALL ON FUNCTION public.brain_collaboration_snapshot_live_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_validate_snapshot_v1(text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_init_repository_v1(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_create_branch_v1(uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_append_commit_v1(uuid,text,uuid,uuid,text,jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_open_change_request_v1(uuid,text,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_resubmit_change_request_v1(uuid,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_review_comment_v1(uuid,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_review_change_request_v1(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_merge_change_request_v1(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_list_change_requests_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_get_change_request_v1(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_read_branch_v1(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brain_collaboration_list_branches_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;


GRANT EXECUTE ON FUNCTION public.brain_collaboration_init_repository_v1(uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_create_branch_v1(uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_append_commit_v1(uuid,text,uuid,uuid,text,jsonb,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_open_change_request_v1(uuid,text,uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_resubmit_change_request_v1(uuid,uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_review_comment_v1(uuid,uuid,text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_review_change_request_v1(uuid,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_merge_change_request_v1(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_list_change_requests_v1(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_get_change_request_v1(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_read_branch_v1(uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_collaboration_list_branches_v1(uuid,text) TO service_role;


