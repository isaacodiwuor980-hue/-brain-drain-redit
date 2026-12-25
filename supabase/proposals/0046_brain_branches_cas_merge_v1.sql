-- PROPOSAL ONLY — do not apply.
--
-- Item O: Server-authoritative Brain branches with compare-and-set (CAS)
-- revision guards and deterministic conflict-checked branch merges.

BEGIN;

CREATE TABLE IF NOT EXISTS public.brain_branches_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id text NOT NULL CHECK (length(btrim(brain_id)) BETWEEN 1 AND 120),
  branch_name text NOT NULL CHECK (branch_name ~ '^[a-z0-9/_-]{1,64}$'),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  base_revision integer NOT NULL CHECK (base_revision >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  nodes_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(nodes_json) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brain_id, branch_name)
);

REVOKE ALL ON TABLE public.brain_branches_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.brain_branches_v1 ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.fork_brain_branch_v1(
  p_brain_id text,
  p_branch_name text,
  p_actor_id uuid,
  p_base_revision integer,
  p_nodes_json jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF p_brain_id IS NULL OR p_actor_id IS NULL
     OR p_branch_name IS NULL OR p_branch_name !~ '^[a-z0-9/_-]{1,64}$'
     OR p_base_revision < 0 OR p_nodes_json IS NULL OR jsonb_typeof(p_nodes_json) <> 'array' THEN
    RAISE EXCEPTION 'Invalid Brain branch fork' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.brain_branches_v1 (brain_id, branch_name, owner_id, base_revision, revision, nodes_json)
  VALUES (p_brain_id, p_branch_name, p_actor_id, p_base_revision, 1, p_nodes_json)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.commit_brain_branch_v1(
  p_branch_id uuid,
  p_actor_id uuid,
  p_expected_revision integer,
  p_nodes_json jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_branch public.brain_branches_v1%ROWTYPE;
BEGIN
  IF p_branch_id IS NULL OR p_actor_id IS NULL OR p_nodes_json IS NULL OR jsonb_typeof(p_nodes_json) <> 'array' THEN
    RAISE EXCEPTION 'Invalid Brain branch commit' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_branch FROM public.brain_branches_v1 WHERE id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_branch.owner_id <> p_actor_id THEN
    RAISE EXCEPTION 'Only the branch owner can commit changes' USING ERRCODE = '42501';
  END IF;

  IF v_branch.revision <> p_expected_revision THEN
    RETURN jsonb_build_object(
      'committed', false,
      'conflict', true,
      'currentRevision', v_branch.revision
    );
  END IF;

  UPDATE public.brain_branches_v1
  SET revision = revision + 1,
      nodes_json = p_nodes_json,
      updated_at = now()
  WHERE id = p_branch_id;

  RETURN jsonb_build_object(
    'committed', true,
    'conflict', false,
    'currentRevision', v_branch.revision + 1
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.merge_brain_branch_v1(
  p_source_branch_id uuid,
  p_target_branch_id uuid,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_src public.brain_branches_v1%ROWTYPE;
  v_dst public.brain_branches_v1%ROWTYPE;
  v_conflicts jsonb;
  v_merged jsonb;
BEGIN
  SELECT * INTO v_src FROM public.brain_branches_v1 WHERE id = p_source_branch_id FOR UPDATE;
  SELECT * INTO v_dst FROM public.brain_branches_v1 WHERE id = p_target_branch_id FOR UPDATE;
  IF v_src.id IS NULL OR v_dst.id IS NULL OR v_src.brain_id <> v_dst.brain_id THEN
    RAISE EXCEPTION 'Compatible Brain branches not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_dst.owner_id <> p_actor_id THEN
    RAISE EXCEPTION 'Only the target branch owner can merge' USING ERRCODE = '42501';
  END IF;

  -- Deterministic conflict detection: same node id with differing payload.
  SELECT coalesce(jsonb_agg(s->>'id' ORDER BY s->>'id'), '[]'::jsonb)
  INTO v_conflicts
  FROM jsonb_array_elements(v_src.nodes_json) AS s
  JOIN jsonb_array_elements(v_dst.nodes_json) AS t
    ON (s->>'id') = (t->>'id')
  WHERE s IS DISTINCT FROM t;

  IF jsonb_array_length(v_conflicts) > 0 THEN
    RETURN jsonb_build_object(
      'merged', false,
      'conflicts', v_conflicts,
      'revision', v_dst.revision
    );
  END IF;

  SELECT coalesce(jsonb_agg(node ORDER BY node->>'id'), '[]'::jsonb)
  INTO v_merged
  FROM (
    SELECT t AS node FROM jsonb_array_elements(v_dst.nodes_json) AS t
    UNION ALL
    SELECT s AS node FROM jsonb_array_elements(v_src.nodes_json) AS s
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_dst.nodes_json) AS t2 WHERE (t2->>'id') = (s->>'id')
    )
  ) AS combined;

  UPDATE public.brain_branches_v1
  SET nodes_json = v_merged,
      revision = revision + 1,
      updated_at = now()
  WHERE id = p_target_branch_id;

  RETURN jsonb_build_object(
    'merged', true,
    'conflicts', '[]'::jsonb,
    'revision', v_dst.revision + 1
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.fork_brain_branch_v1(text, text, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commit_brain_branch_v1(uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.merge_brain_branch_v1(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fork_brain_branch_v1(text, text, uuid, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.commit_brain_branch_v1(uuid, uuid, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.merge_brain_branch_v1(uuid, uuid, uuid) TO service_role;

COMMIT;
