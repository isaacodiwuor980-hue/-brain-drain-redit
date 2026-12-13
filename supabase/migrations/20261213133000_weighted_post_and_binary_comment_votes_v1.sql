-- Weighted post reactions + binary comment votes v1.
-- Tested twice for migration idempotency and with synthetic acceptance flows
-- against both connected Supabase projects inside rollback transactions.
-- No live records were retained. All release interlocks remain false.
-- The legacy subject-based function from 0007 is intentionally not replayed.

BEGIN;

-- Compatibility bridge for the primary project's legacy comments schema.
ALTER TABLE public.comments ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.comments ADD COLUMN IF NOT EXISTS edited_at timestamptz;
DO $comment_compat$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='comments' AND column_name='is_deleted'
  ) THEN
    UPDATE public.comments
      SET deleted_at = updated_at
      WHERE is_deleted IS TRUE AND deleted_at IS NULL;
  END IF;
END $comment_compat$;


-- TSRG foundation: reaction tier column, legacy-safe default and score helpers.
-- TSRG v2 additive, service-only foundation. No jobs, triggers, backfills of
-- velocity, reputation, clusters or labels. Do not apply until identity mapping,
-- privacy, migrations and rollout are approved and tested on staging.
-- Existing reactions obtain the compatibility default 'mouth'; this does NOT
-- imply that a user made a confidence stake. Do not treat legacy votes as stakes.
-- Rollback (after stopping any future consumers; BACK UP the affected data):
-- DROP TABLE IF EXISTS public.tsrg_jobs, public.daily_stake_budget,
-- public.user_cohort_fingerprint, public.post_accuracy_label,
-- public.post_flag_state, public.ring_identity, public.covote_edge,
-- public.post_velocity_hourly, public.user_cluster, public.user_tag_authority;
-- ALTER TABLE public.reactions DROP COLUMN IF EXISTS tier;
-- Dropping these objects destroys collected data; do not run without approval.

ALTER TABLE public.reactions ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'mouth'
  CHECK (tier IN ('mouth', 'lunch', 'house', 'life'));
CREATE TABLE IF NOT EXISTS public.user_tag_authority (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tag text NOT NULL, affinity_score numeric(8,4) NOT NULL DEFAULT 0,
  affinity_norm numeric(5,4) NOT NULL DEFAULT 0 CHECK (affinity_norm BETWEEN 0 AND 1),
  z_score numeric(5,4) NOT NULL DEFAULT 0 CHECK (z_score BETWEEN 0 AND 1),
  self_declared boolean NOT NULL DEFAULT false,
  authority numeric(5,4) NOT NULL DEFAULT 0 CHECK (authority BETWEEN 0 AND 1),
  authority_tier smallint NOT NULL DEFAULT 0 CHECK (authority_tier BETWEEN 0 AND 4),
  evidence_count integer NOT NULL DEFAULT 0, bridging_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_uta_tag_auth ON public.user_tag_authority(tag, authority DESC);
CREATE TABLE IF NOT EXISTS public.user_cluster (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  cluster_id text NOT NULL, assigned_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_uc_cluster ON public.user_cluster(cluster_id);
CREATE TABLE IF NOT EXISTS public.post_velocity_hourly (
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  hour_bucket timestamptz NOT NULL, up_mass bigint NOT NULL DEFAULT 0,
  down_mass bigint NOT NULL DEFAULT 0, stake_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, hour_bucket)
);
CREATE INDEX IF NOT EXISTS idx_pvh_bucket ON public.post_velocity_hourly(hour_bucket DESC);
CREATE TABLE IF NOT EXISTS public.covote_edge (
  u1 uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  u2 uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  weight integer NOT NULL DEFAULT 1 CHECK (weight > 0), last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (u1, u2), CHECK (u1 < u2)
);
CREATE INDEX IF NOT EXISTS idx_covote_u1 ON public.covote_edge(u1);
CREATE INDEX IF NOT EXISTS idx_covote_u2 ON public.covote_edge(u2);
CREATE TABLE IF NOT EXISTS public.ring_identity (
  hash text PRIMARY KEY, members text[] NOT NULL, flagged_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.post_flag_state (
  post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  brigade_damping numeric(3,2) NOT NULL DEFAULT 1 CHECK (brigade_damping BETWEEN 0 AND 1),
  brigade_until timestamptz, ring_damping numeric(3,2) NOT NULL DEFAULT 1 CHECK (ring_damping BETWEEN 0 AND 1),
  ring_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.post_accuracy_label (
  post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  truth_score numeric(10,6) NOT NULL,
  accuracy_label text NOT NULL CHECK (accuracy_label IN ('unverified', 'contested', 'community_validated', 'cross_cluster_validated', 'high_confidence')),
  bridging_clusters integer NOT NULL DEFAULT 0, effective_stake_mass bigint NOT NULL,
  label_computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pal_label ON public.post_accuracy_label(accuracy_label, truth_score DESC);
CREATE TABLE IF NOT EXISTS public.user_cohort_fingerprint (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  fingerprint text NOT NULL, first_seen timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ucf_fp ON public.user_cohort_fingerprint(fingerprint);
CREATE TABLE IF NOT EXISTS public.daily_stake_budget (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, tag text NOT NULL,
  day date NOT NULL, used_mass bigint NOT NULL DEFAULT 0 CHECK (used_mass >= 0),
  PRIMARY KEY (user_id, tag, day)
);
CREATE TABLE IF NOT EXISTS public.tsrg_jobs (
  name text PRIMARY KEY, last_run_at timestamptz, next_run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz, locked_by text, payload jsonb NOT NULL DEFAULT '{}'::jsonb
);
-- No anonymous or authenticated direct table access. Service role must also
-- enforce per-operation authorization; RLS does not restrict its bypass role.
DO $$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['user_tag_authority','user_cluster','post_velocity_hourly','covote_edge','ring_identity','post_flag_state','post_accuracy_label','user_cohort_fingerprint','daily_stake_budget','tsrg_jobs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', tbl);
  END LOOP;
END $$;


-- 0007 also creates a legacy subject-based reaction RPC. Do not replay that
-- identity function: Supabase Auth UUID is the only supported identity.
ALTER TABLE public.reactions
  ADD COLUMN IF NOT EXISTS reaction_tier_source text NOT NULL DEFAULT 'legacy_default'
  CHECK (reaction_tier_source IN ('legacy_default','explicit_choice'));


-- Tiered vote foundation, atomic comment lifecycle, and versioned vote revisions.
-- Included source: supabase/migrations/0011_tiered_vote_foundation.sql
-- REVIEW/STAGING ONLY. Additive, service-only foundation for explicit tiered
-- votes. Depends on reviewed 0001/0007 schema and trusted identity mapping.
-- It does not create authority grants, infer expertise, replace ordinary
-- reactions, enable a UI or implement abuse detection/penalties.
-- Rollback: stop all consumers first. Dropping these tables destroys votes and
-- authority records; use only with approval and a verified backup/restore plan.

CREATE TABLE IF NOT EXISTS public.topic_authority_grants (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  topic_id text NOT NULL REFERENCES public.topics(id),
  authority_score numeric(5,4) NOT NULL CHECK (authority_score >= 0.1 AND authority_score <= 1),
  reviewer_id uuid NOT NULL REFERENCES auth.users(id),
  evidence_reference text NOT NULL CHECK (char_length(evidence_reference) BETWEEN 1 AND 200),
  verified_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (user_id, topic_id)
);

CREATE TABLE IF NOT EXISTS public.tiered_post_votes (
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('upvote', 'downvote')),
  tier text NOT NULL CHECK (tier IN ('mouth', 'lunch', 'house', 'life')),
  authority_score_snapshot numeric(5,4) NOT NULL CHECK (authority_score_snapshot >= 0.1 AND authority_score_snapshot <= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS tiered_post_votes_post_idx ON public.tiered_post_votes(post_id);
ALTER TABLE public.topic_authority_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tiered_post_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.topic_authority_grants, public.tiered_post_votes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.topic_authority_grants, public.tiered_post_votes TO service_role;

-- The caller is responsible for authenticating the subject and authorizing
-- the service operation. The database resolves the mapping and post topic;
-- it never trusts a client-supplied authority score or topic. NULL/NULL
-- removes the caller's vote, including after a grant is revoked. This setter
-- does not provide cross-request version ordering or replay protection.
CREATE OR REPLACE FUNCTION public.set_tiered_post_vote(
  p_subject text, p_post_id text, p_direction text, p_tier text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid; v_topic text; v_score numeric;
BEGIN
  IF p_subject IS NULL OR p_subject = '' OR p_post_id IS NULL OR p_post_id = '' OR
     (p_direction IS NULL AND p_tier IS NOT NULL) OR
     (p_direction IS NOT NULL AND (p_direction NOT IN ('upvote', 'downvote') OR
       p_tier IS NULL OR p_tier NOT IN ('mouth', 'lunch', 'house', 'life'))) THEN
    RAISE EXCEPTION 'Invalid tiered vote' USING ERRCODE = '22023';
  END IF;
  SELECT supabase_uid INTO v_uid FROM public.user_identity_map WHERE firebase_subject = p_subject;
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Identity mapping required' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || p_post_id, 0));
  -- Hold the post stable while checking its current topic and saving the vote.
  SELECT topic_id INTO v_topic FROM public.posts WHERE id = p_post_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002'; END IF;
  IF p_direction IS NULL THEN
    DELETE FROM public.tiered_post_votes WHERE post_id = p_post_id AND user_id = v_uid;
    RETURN jsonb_build_object('postId', p_post_id, 'direction', NULL, 'tier', NULL);
  END IF;
  -- An active grant is topic-specific. Missing or revoked grants use the
  -- baseline; no authority is inferred from user-provided interests.
  -- FOR SHARE serializes against concurrent updates to an existing grant.
  SELECT authority_score INTO v_score FROM public.topic_authority_grants
    WHERE user_id = v_uid AND topic_id = v_topic AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN v_score := 0.1; END IF;
  INSERT INTO public.tiered_post_votes(post_id, user_id, direction, tier, authority_score_snapshot)
    VALUES(p_post_id, v_uid, p_direction, p_tier, v_score)
    ON CONFLICT(post_id, user_id) DO UPDATE
      SET direction = EXCLUDED.direction, tier = EXCLUDED.tier,
          authority_score_snapshot = EXCLUDED.authority_score_snapshot, updated_at = now();
  RETURN jsonb_build_object('postId', p_post_id, 'direction', p_direction, 'tier', p_tier);
END $$;
REVOKE ALL ON FUNCTION public.set_tiered_post_vote(text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_tiered_post_vote(text,text,text,text) TO service_role;

-- Included source: supabase/migrations/0020_atomic_comment_threads.sql
-- Atomic Reddit-style comment lifecycle operations. All writes require the
-- server to verify the Supabase Auth session and pass auth.users.id.
ALTER TABLE public.comments
  ADD COLUMN IF NOT EXISTS is_pinned boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_comments_post_thread_order
  ON public.comments(post_id, parent_id, is_pinned DESC, created_at ASC, id ASC);

CREATE OR REPLACE FUNCTION public.create_post_comment(
  p_user_id uuid, p_post_id text, p_parent_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_post_id IS NULL OR p_post_id = '' OR p_content IS NULL OR
     char_length(btrim(p_content)) < 1 OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002'; END IF;
  IF p_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.comments
      WHERE id = p_parent_id AND post_id = p_post_id AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent comment not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  INSERT INTO public.comments(id, post_id, parent_id, user_id, content)
    VALUES (gen_random_uuid()::text, p_post_id, p_parent_id, p_user_id, btrim(p_content))
    RETURNING * INTO v_comment;
  UPDATE public.posts SET comment_count = comment_count + 1 WHERE id = p_post_id;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', false, 'isPinned', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_post_comment(
  p_user_id uuid, p_comment_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL OR p_content IS NULL OR
     char_length(btrim(p_content)) < 1 OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment update' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND OR v_comment.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.comments SET content = btrim(p_content), edited_at = now()
    WHERE id = p_comment_id RETURNING * INTO v_comment;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', (extract(epoch from v_comment.edited_at) * 1000)::bigint,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment deletion' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002'; END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;
  IF v_comment.deleted_at IS NULL THEN
    UPDATE public.comments SET deleted_at = now(), content = '[deleted]', edited_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
    UPDATE public.posts SET comment_count = greatest(0, comment_count - 1)
      WHERE id = v_comment.post_id;
  END IF;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', '[deleted]',
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', true, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.toggle_post_comment_pin(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_post_id text; v_parent_id text; v_is_pinned boolean; v_author_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid pin request' USING ERRCODE = '22023';
  END IF;
  SELECT post_id, parent_id, is_pinned INTO v_post_id, v_parent_id, v_is_pinned
    FROM public.comments WHERE id = p_comment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR v_parent_id IS NULL THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT user_id INTO v_author_id FROM public.posts WHERE id = v_post_id FOR UPDATE;
  IF NOT FOUND OR v_author_id <> p_user_id THEN
    RAISE EXCEPTION 'Post author permission required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.comments SET is_pinned = false
    WHERE post_id = v_post_id AND parent_id IS NOT DISTINCT FROM v_parent_id AND is_pinned;
  IF NOT v_is_pinned THEN
    UPDATE public.comments SET is_pinned = true WHERE id = p_comment_id;
  END IF;
  RETURN jsonb_build_object('commentId', p_comment_id, 'isPinned', NOT v_is_pinned);
END;
$$;

REVOKE ALL ON FUNCTION public.create_post_comment(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.edit_post_comment(uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_post_comment(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toggle_post_comment_pin(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_post_comment(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.edit_post_comment(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_post_comment(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.toggle_post_comment_pin(uuid,text) TO service_role;
-- Included source: supabase/migrations/0021_reversible_comment_tombstones.sql
-- Correct reversible tombstone semantics for authenticated comments.
-- Keep the original comment body in storage; only return a tombstone to readers.
CREATE OR REPLACE FUNCTION public.delete_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment deletion' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002'; END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;
  IF v_comment.deleted_at IS NULL THEN
    UPDATE public.comments SET deleted_at = now(), edited_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
    UPDATE public.posts SET comment_count = greatest(0, comment_count - 1)
      WHERE id = v_comment.post_id;
  END IF;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', '[deleted]',
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', true, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment restore' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002'; END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;
  IF v_comment.deleted_at IS NOT NULL THEN
    UPDATE public.comments SET deleted_at = null WHERE id = p_comment_id RETURNING * INTO v_comment;
    UPDATE public.posts SET comment_count = comment_count + 1 WHERE id = v_comment.post_id;
  END IF;
  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', case when v_comment.edited_at is null then null else (extract(epoch from v_comment.edited_at) * 1000)::bigint end,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_post_comment(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_post_comment(uuid,text) TO service_role;
-- Included source: supabase/migrations/0024_versioned_two_step_weighted_reactions.sql
-- Versioned private weighted reactions with mandatory remove-then-select.
-- Source-only migration: voting routes and UI remain hard-disabled until
-- identity provisioning, all writers, recovery and live authorization are
-- independently verified.
--
-- This protocol uses the canonical Supabase Auth UUID. The API derives
-- p_user_id from the verified Supabase access token; no legacy identity map is used.
-- Clients never receive counts, scores, other voter IDs or operation receipts.

CREATE TABLE IF NOT EXISTS public.weighted_vote_revisions (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 120),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (user_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS public.weighted_vote_operations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 120),
  desired_direction text CHECK (desired_direction IN ('upvote', 'downvote')),
  desired_tier text CHECK (desired_tier IN ('mouth', 'lunch', 'house', 'life')),
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  result_revision bigint NOT NULL CHECK (result_revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id),
  CHECK (
    (desired_direction IS NULL AND desired_tier IS NULL)
    OR (desired_direction IS NOT NULL AND desired_tier IS NOT NULL)
  )
);

ALTER TABLE public.weighted_vote_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weighted_vote_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.weighted_vote_revisions
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.weighted_vote_operations
  FROM PUBLIC, anon, authenticated, service_role;

-- Reaction rows are readable by the server for own-state projection and
-- repost rendering, but no role may mutate them outside the RPCs below.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.reactions FROM PUBLIC, anon, authenticated, service_role;
REVOKE SELECT ON TABLE public.reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reactions TO service_role;

-- Older deployments may contain a one-step writer that is not part of
-- this repository's clean migration chain. Revoke it when present; never make
-- a fresh install fail because an optional legacy function is absent.
DO $legacy_writer$
BEGIN
  IF to_regprocedure('public.toggle_weighted_reaction(uuid,text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$legacy_writer$;

DO $migration$
BEGIN
  -- The old preview function accepts an arbitrary user UUID and returns that
  -- person's vote state. Revoke it so the versioned API cannot be bypassed or
  -- used as a cross-account vote-state oracle by a stale server handler.
  IF to_regprocedure('public.preview_reaction_state(uuid,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.preview_reaction_state(uuid,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;

  -- The pre-v2 authority-weighted vote store is no longer a supported writer.
  -- Disable direct service-role access as well as its historical SECURITY
  -- DEFINER setter; retain the table and its rows for audit/reconciliation.
  IF to_regclass('public.tiered_post_votes') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public.tiered_post_votes FROM PUBLIC, anon, authenticated, service_role';
  END IF;

  IF to_regprocedure('public.toggle_post_reaction_atomic(text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.toggle_post_reaction_atomic(text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_post_reaction_atomic(text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_post_reaction_atomic(text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_tiered_post_vote(text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_tiered_post_vote(text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.set_tiered_post_vote_v2(text,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_tiered_post_vote_v2(text,text,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.experimental_set_vote_cas(text,text,text,bigint,uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.experimental_set_vote_cas(text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.experimental_set_vote_two_step(text,text,text,bigint,uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.experimental_set_vote_two_step(text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.get_weighted_reaction_state(
  p_user_id uuid,
  p_target_type text,
  p_target_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint := 0;
  v_count integer := 0;
  v_direction text;
  v_tier text;
  v_source text;
  v_post_id text;
BEGIN
  IF p_user_id IS NULL
     OR p_target_type IS NULL
     OR p_target_type NOT IN ('post', 'comment')
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid vote target' USING ERRCODE = '22023';
  END IF;

  IF p_target_type = 'post' THEN
    SELECT id INTO v_post_id FROM public.posts WHERE id = p_target_id;
  ELSE
    SELECT post_id INTO v_post_id
      FROM public.comments
      WHERE id = p_target_id AND deleted_at IS NULL;
  END IF;

  IF v_post_id IS NULL THEN
    RAISE EXCEPTION 'Vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = p_target_type
      AND target_id = p_target_id;

  v_revision := coalesce(v_revision, 0);

  SELECT count(*)::integer,
         min(reaction_type),
         min(tier),
         min(reaction_tier_source)
    INTO v_count, v_direction, v_tier, v_source
    FROM public.reactions
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_count > 1 OR (
    v_count = 1 AND (
      v_source IS DISTINCT FROM 'explicit_choice'
      OR v_tier IS NULL
      OR v_tier NOT IN ('mouth', 'lunch', 'house', 'life')
    )
  ) THEN
    RETURN jsonb_build_object(
      'targetType', p_target_type,
      'targetId', p_target_id,
      'revision', v_revision,
      'status', 'needs_review',
      'reaction', null
    );
  END IF;

  RETURN jsonb_build_object(
    'targetType', p_target_type,
    'targetId', p_target_id,
    'revision', v_revision,
    'status', 'ready',
    'reaction', CASE
      WHEN v_count = 1 THEN jsonb_build_object('direction', v_direction, 'tier', v_tier)
      ELSE null
    END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_weighted_reaction_two_step(
  p_user_id uuid,
  p_target_type text,
  p_target_id text,
  p_desired_direction text,
  p_desired_tier text,
  p_expected_revision bigint,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint;
  v_existing_count integer := 0;
  v_existing_direction text;
  v_existing_tier text;
  v_existing_source text;
  v_post_id text;
  v_previous public.weighted_vote_operations%ROWTYPE;
  v_result_revision bigint;
BEGIN
  IF p_user_id IS NULL
     OR p_target_type IS NULL
     OR p_target_type NOT IN ('post', 'comment')
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid vote request' USING ERRCODE = '22023';
  END IF;

  IF p_desired_direction IS NULL THEN
    IF p_desired_tier IS NOT NULL THEN
      RAISE EXCEPTION 'Tier must be null when removing a vote' USING ERRCODE = '22023';
    END IF;
  ELSIF p_desired_direction IN ('upvote', 'downvote') THEN
    IF p_desired_tier IS NULL
       OR p_desired_tier NOT IN ('mouth', 'lunch', 'house', 'life') THEN
      RAISE EXCEPTION 'Invalid vote tier' USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid vote direction' USING ERRCODE = '22023';
  END IF;

  -- Serialize reuse of one caller-scoped operation ID even if buggy clients
  -- submit it against two different targets at the same time. This makes the
  -- receipt lookup deterministic before the target/revision locks are acquired.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'weighted-vote-operation:' || p_user_id::text || ':' || p_operation_id::text, 0
  ));

  -- Lock the target against concurrent deletion before the per-user revision.
  IF p_target_type = 'post' THEN
    SELECT id INTO v_post_id
      FROM public.posts WHERE id = p_target_id FOR SHARE;
  ELSE
    SELECT post_id INTO v_post_id
      FROM public.comments
      WHERE id = p_target_id AND deleted_at IS NULL
      FOR SHARE;
  END IF;

  IF v_post_id IS NULL THEN
    RAISE EXCEPTION 'Vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.weighted_vote_revisions(user_id, target_type, target_id)
    VALUES (p_user_id, p_target_type, p_target_id)
    ON CONFLICT (user_id, target_type, target_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = p_target_type
      AND target_id = p_target_id
    FOR UPDATE;

  -- A completed operation is safe to replay after a lost response.
  SELECT * INTO v_previous
    FROM public.weighted_vote_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF v_previous.target_type IS DISTINCT FROM p_target_type
       OR v_previous.target_id IS DISTINCT FROM p_target_id
       OR v_previous.desired_direction IS DISTINCT FROM p_desired_direction
       OR v_previous.desired_tier IS DISTINCT FROM p_desired_tier
       OR v_previous.expected_revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Operation ID reused with different intent' USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'targetType', p_target_type,
      'targetId', p_target_id,
      'revision', v_previous.result_revision,
      'direction', v_previous.desired_direction,
      'tier', v_previous.desired_tier,
      'replayed', true
    );
  END IF;

  IF v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Vote version conflict' USING ERRCODE = '40001';
  END IF;

  SELECT count(*)::integer,
         min(reaction_type),
         min(tier),
         min(reaction_tier_source)
    INTO v_existing_count, v_existing_direction, v_existing_tier, v_existing_source
    FROM public.reactions
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_existing_count > 1 OR (
    v_existing_count = 1 AND (
      v_existing_source IS DISTINCT FROM 'explicit_choice'
      OR v_existing_tier IS NULL
      OR v_existing_tier NOT IN ('mouth', 'lunch', 'house', 'life')
    )
  ) THEN
    RAISE EXCEPTION 'Existing vote requires review' USING ERRCODE = '23514';
  END IF;

  -- Direction and confidence tier are both part of a selected position.
  -- Either change requires a separate removal operation before selection.
  IF v_existing_count = 1
     AND p_desired_direction IS NOT NULL
     AND (v_existing_direction IS DISTINCT FROM p_desired_direction OR v_existing_tier IS DISTINCT FROM p_desired_tier) THEN
    RAISE EXCEPTION 'Remove your current position before selecting another' USING ERRCODE = '23514';
  END IF;

  v_result_revision := v_revision;

  IF v_existing_count = 1 AND p_desired_direction IS NULL THEN
    DELETE FROM public.reactions
      WHERE target_type = p_target_type
        AND target_id = p_target_id
        AND user_id = p_user_id
        AND reaction_type IN ('upvote', 'downvote');

    UPDATE public.weighted_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id
        AND target_type = p_target_type
        AND target_id = p_target_id
      RETURNING revision INTO v_result_revision;

  ELSIF v_existing_count = 0 AND p_desired_direction IS NOT NULL THEN
    INSERT INTO public.reactions(
      target_type, target_id, user_id, reaction_type, tier, reaction_tier_source
    ) VALUES (
      p_target_type, p_target_id, p_user_id, p_desired_direction, p_desired_tier, 'explicit_choice'
    );

    UPDATE public.weighted_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id
        AND target_type = p_target_type
        AND target_id = p_target_id
      RETURNING revision INTO v_result_revision;
  END IF;

  -- Empty removal and repeated identical selection are recorded no-ops.
  INSERT INTO public.weighted_vote_operations(
    user_id, operation_id, target_type, target_id,
    desired_direction, desired_tier, expected_revision, result_revision
  ) VALUES (
    p_user_id, p_operation_id, p_target_type, p_target_id,
    p_desired_direction, p_desired_tier, p_expected_revision, v_result_revision
  );

  RETURN jsonb_build_object(
    'targetType', p_target_type,
    'targetId', p_target_id,
    'revision', v_result_revision,
    'direction', p_desired_direction,
    'tier', p_desired_tier,
    'replayed', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_weighted_reaction_state(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_weighted_reaction_two_step(uuid, text, text, text, text, bigint, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_weighted_reaction_state(uuid, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_weighted_reaction_two_step(uuid, text, text, text, text, bigint, uuid)
  TO service_role;

-- Included source: supabase/migrations/0025_repair_comment_count_and_idempotency.sql
-- Repair the Supabase comment lifecycle counter and make comment creation
-- safe to reconcile after an uncertain client response.
--
-- The base schema has comments_count_sync AFTER INSERT OR DELETE. Migration
-- 0020's create_post_comment also incremented comment_count manually, so a new
-- comment can be counted twice. The original trigger also counted tombstoned
-- rows, while delete/restore RPCs adjusted the counter manually. Recalculate
-- from visible rows on insert/delete/tombstone/restore and remove duplicate
-- manual counter mutations from every lifecycle RPC.
--
-- The new idempotent create RPC accepts a client-generated stable text ID.
-- Retrying the same ID and identical owned payload returns the existing row;
-- reusing an ID for different content/ownership is a conflict. This permits a
-- caller to reconcile a lost response without blind replay or duplicate
-- comments. Confidential/device-only comments must not call this RPC.
--
-- This is a forward migration source only. It has not been applied to staging
-- or production in this session.

CREATE OR REPLACE FUNCTION public.update_post_comment_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affected_post_id text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    affected_post_id := OLD.post_id;
    UPDATE public.posts
       SET comment_count = (
         SELECT count(*)::integer
           FROM public.comments c
          WHERE c.post_id = affected_post_id
            AND c.deleted_at IS NULL
       )
     WHERE id = affected_post_id;
    RETURN OLD;
  END IF;

  affected_post_id := NEW.post_id;
  UPDATE public.posts
     SET comment_count = (
       SELECT count(*)::integer
         FROM public.comments c
        WHERE c.post_id = affected_post_id
          AND c.deleted_at IS NULL
     )
   WHERE id = affected_post_id;

  IF TG_OP = 'UPDATE' AND OLD.post_id IS DISTINCT FROM NEW.post_id THEN
    affected_post_id := OLD.post_id;
    UPDATE public.posts
       SET comment_count = (
         SELECT count(*)::integer
           FROM public.comments c
          WHERE c.post_id = affected_post_id
            AND c.deleted_at IS NULL
       )
     WHERE id = affected_post_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS comments_count_sync ON public.comments;
CREATE TRIGGER comments_count_sync
  AFTER INSERT OR DELETE OR UPDATE OF deleted_at, post_id
  ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION public.update_post_comment_count();

REVOKE ALL ON FUNCTION public.update_post_comment_count()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS idx_comments_active_post
  ON public.comments(post_id)
  WHERE deleted_at IS NULL;

-- The staging catalog confirmed this index duplicates the base
-- comments_parent_idx on (parent_id). Keep the original canonical index.
DROP INDEX IF EXISTS public.idx_comments_parent_id;

-- Force all comment writes through the ownership-checked RPCs above.
-- Reads retain the existing RLS/public-comment policy; no browser role or the
-- API service role can bypass the atomic lifecycle functions with direct DML.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.comments FROM PUBLIC, anon, authenticated, service_role;

-- Keep the legacy server-generated ID signature, but rely exclusively on the
-- trigger for comment_count. New clients should use the idempotent function.
CREATE OR REPLACE FUNCTION public.create_post_comment(
  p_user_id uuid, p_post_id text, p_parent_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_post_id IS NULL OR p_post_id = ''
     OR p_content IS NULL OR char_length(btrim(p_content)) < 1
     OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.comments
      WHERE id = p_parent_id AND post_id = p_post_id AND deleted_at IS NULL
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent comment not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  INSERT INTO public.comments(id, post_id, parent_id, user_id, content)
    VALUES (gen_random_uuid()::text, p_post_id, p_parent_id, p_user_id, btrim(p_content))
    RETURNING * INTO v_comment;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_post_comment_idempotent(
  p_user_id uuid,
  p_comment_id text,
  p_post_id text,
  p_parent_id text,
  p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL
     OR p_comment_id IS NULL OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR (p_parent_id IS NOT NULL AND p_parent_id !~ '^[A-Za-z0-9_-]{1,120}$')
     OR p_content IS NULL OR char_length(btrim(p_content)) < 1
     OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment' USING ERRCODE = '22023';
  END IF;

  -- Lock order is post then comment for all comment lifecycle functions.
  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_comment FROM public.comments
    WHERE id = p_comment_id FOR UPDATE;
  IF FOUND THEN
    IF v_comment.user_id IS DISTINCT FROM p_user_id
       OR v_comment.post_id IS DISTINCT FROM p_post_id
       OR v_comment.parent_id IS DISTINCT FROM p_parent_id
       OR v_comment.content IS DISTINCT FROM btrim(p_content) THEN
      RAISE EXCEPTION 'Comment ID already belongs to a different operation'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
      'authorId', v_comment.user_id, 'content', v_comment.content,
      'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
      'editedAt', CASE WHEN v_comment.edited_at IS NULL THEN null
        ELSE (extract(epoch from v_comment.edited_at) * 1000)::bigint END,
      'isDeleted', v_comment.deleted_at IS NOT NULL,
      'isPinned', v_comment.is_pinned,
      'replayed', true
    );
  END IF;

  IF p_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.comments
      WHERE id = p_parent_id AND post_id = p_post_id AND deleted_at IS NULL
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent comment not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  INSERT INTO public.comments(id, post_id, parent_id, user_id, content)
    VALUES (p_comment_id, p_post_id, p_parent_id, p_user_id, btrim(p_content))
    RETURNING * INTO v_comment;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', false, 'isPinned', false, 'replayed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_post_comment(
  p_user_id uuid, p_comment_id text, p_content text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL OR p_content IS NULL
     OR char_length(btrim(p_content)) < 1 OR char_length(p_content) > 10000 THEN
    RAISE EXCEPTION 'Invalid comment update' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND OR v_comment.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.comments SET content = btrim(p_content), edited_at = now()
    WHERE id = p_comment_id RETURNING * INTO v_comment;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', (extract(epoch from v_comment.edited_at) * 1000)::bigint,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment deletion' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;

  IF v_comment.deleted_at IS NULL THEN
    -- Keep the original body for an authenticated owner restore.
    UPDATE public.comments SET deleted_at = now(), edited_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
    -- comments_count_sync recalculates the visible count exactly once.
  END IF;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', '[deleted]',
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', null, 'isDeleted', true, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_post_comment(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_comment public.comments%rowtype;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid comment restore' USING ERRCODE = '22023';
  END IF;

  SELECT post_id INTO v_post_id FROM public.comments WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR UPDATE;

  SELECT * INTO v_comment FROM public.comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_comment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Comment ownership required' USING ERRCODE = '42501';
  END IF;

  IF v_comment.deleted_at IS NOT NULL THEN
    UPDATE public.comments SET deleted_at = null
      WHERE id = p_comment_id RETURNING * INTO v_comment;
    -- comments_count_sync recalculates the visible count exactly once.
  END IF;

  RETURN jsonb_build_object(
    'id', v_comment.id, 'postId', v_comment.post_id, 'parentId', v_comment.parent_id,
    'authorId', v_comment.user_id, 'content', v_comment.content,
    'createdAt', (extract(epoch from v_comment.created_at) * 1000)::bigint,
    'editedAt', CASE WHEN v_comment.edited_at IS NULL THEN null
      ELSE (extract(epoch from v_comment.edited_at) * 1000)::bigint END,
    'isDeleted', false, 'isPinned', v_comment.is_pinned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.toggle_post_comment_pin(
  p_user_id uuid, p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_post_id text;
  v_parent_id text;
  v_is_pinned boolean;
  v_author_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Invalid pin request' USING ERRCODE = '22023';
  END IF;

  SELECT post_id, parent_id INTO v_post_id, v_parent_id
    FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL;
  IF NOT FOUND OR v_parent_id IS NULL THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT user_id INTO v_author_id FROM public.posts WHERE id = v_post_id FOR UPDATE;
  IF NOT FOUND OR v_author_id <> p_user_id THEN
    RAISE EXCEPTION 'Post author permission required' USING ERRCODE = '42501';
  END IF;

  SELECT is_pinned INTO v_is_pinned
    FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reply not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.comments SET is_pinned = false
    WHERE post_id = v_post_id AND parent_id IS NOT DISTINCT FROM v_parent_id AND is_pinned;
  IF NOT v_is_pinned THEN
    UPDATE public.comments SET is_pinned = true WHERE id = p_comment_id;
  END IF;

  RETURN jsonb_build_object('commentId', p_comment_id, 'isPinned', NOT v_is_pinned);
END;
$$;

-- The old server-generated-ID function is deliberately retired. New writes
-- must use the stable-ID idempotent function so uncertain responses can be
-- reconciled without creating duplicate comments.
REVOKE ALL ON FUNCTION public.create_post_comment(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_post_comment_idempotent(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.edit_post_comment(uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_post_comment(uuid,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_post_comment(uuid,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toggle_post_comment_pin(uuid,text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_post_comment_idempotent(uuid,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.edit_post_comment(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_post_comment(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_post_comment(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.toggle_post_comment_pin(uuid,text) TO service_role;


-- Post-only weighted reaction RPCs, protected by a database-level default-off gate.
-- PROPOSAL ONLY — NOT A DEPLOYABLE MIGRATION.
-- Do not apply until primary-project migration history and live function definitions
-- are reconciled, a backup/restore point is verified, and isolated staging tests pass.
--
-- This proposal narrows weighted-vote RPCs to original posts only. It preserves
-- existing operation receipts and target-type table constraints so historical
-- comment-target rows are not deleted or rewritten. The application API already
-- rejects weighted comment requests before reaching these RPCs.
BEGIN;
CREATE SCHEMA IF NOT EXISTS tsrg_private;
REVOKE ALL ON SCHEMA tsrg_private FROM PUBLIC, anon, authenticated, service_role;

-- Database-level interlock. Replacing this constant with true requires a
-- separate reviewed activation migration after all API and privacy gates pass.
CREATE OR REPLACE FUNCTION tsrg_private.weighted_post_vote_release_approved()
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT false;
$function$;
REVOKE ALL ON FUNCTION tsrg_private.weighted_post_vote_release_approved()
  FROM PUBLIC, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION public.get_weighted_reaction_state(
  p_user_id uuid,
  p_target_type text,
  p_target_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint := 0;
  v_count integer := 0;
  v_direction text;
  v_tier text;
  v_source text;
  v_post_id text;
BEGIN
  IF p_user_id IS NULL
     OR p_target_type IS NULL
     OR p_target_type IS DISTINCT FROM 'post'
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid vote target' USING ERRCODE = '22023';
  END IF;

  IF NOT tsrg_private.weighted_post_vote_release_approved() THEN
    RAISE EXCEPTION 'Weighted post voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_post_id FROM public.posts WHERE id = p_target_id;

  IF v_post_id IS NULL THEN
    RAISE EXCEPTION 'Vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = p_target_type
      AND target_id = p_target_id;

  v_revision := coalesce(v_revision, 0);

  SELECT count(*)::integer,
         min(reaction_type),
         min(tier),
         min(reaction_tier_source)
    INTO v_count, v_direction, v_tier, v_source
    FROM public.reactions
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_count > 1 OR (
    v_count = 1 AND (
      v_source IS DISTINCT FROM 'explicit_choice'
      OR v_tier IS NULL
      OR v_tier NOT IN ('mouth', 'lunch', 'house', 'life')
    )
  ) THEN
    RETURN jsonb_build_object(
      'targetType', p_target_type,
      'targetId', p_target_id,
      'revision', v_revision,
      'status', 'needs_review',
      'reaction', null
    );
  END IF;

  RETURN jsonb_build_object(
    'targetType', p_target_type,
    'targetId', p_target_id,
    'revision', v_revision,
    'status', 'ready',
    'reaction', CASE
      WHEN v_count = 1 THEN jsonb_build_object('direction', v_direction, 'tier', v_tier)
      ELSE null
    END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_weighted_reaction_two_step(
  p_user_id uuid,
  p_target_type text,
  p_target_id text,
  p_desired_direction text,
  p_desired_tier text,
  p_expected_revision bigint,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint;
  v_existing_count integer := 0;
  v_existing_direction text;
  v_existing_tier text;
  v_existing_source text;
  v_post_id text;
  v_previous public.weighted_vote_operations%ROWTYPE;
  v_result_revision bigint;
BEGIN
  IF NOT tsrg_private.weighted_post_vote_release_approved() THEN
    RAISE EXCEPTION 'Weighted post voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR p_target_type IS NULL
     OR p_target_type IS DISTINCT FROM 'post'
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid vote request' USING ERRCODE = '22023';
  END IF;

  IF p_desired_direction IS NULL THEN
    IF p_desired_tier IS NOT NULL THEN
      RAISE EXCEPTION 'Tier must be null when removing a vote' USING ERRCODE = '22023';
    END IF;
  ELSIF p_desired_direction IN ('upvote', 'downvote') THEN
    IF p_desired_tier IS NULL
       OR p_desired_tier NOT IN ('mouth', 'lunch', 'house', 'life') THEN
      RAISE EXCEPTION 'Invalid vote tier' USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid vote direction' USING ERRCODE = '22023';
  END IF;

  IF NOT tsrg_private.weighted_post_vote_release_approved() THEN
    RAISE EXCEPTION 'Weighted post voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;

  -- Serialize reuse of one caller-scoped operation ID even if buggy clients
  -- submit it against two different targets at the same time. This makes the
  -- receipt lookup deterministic before the target/revision locks are acquired.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'weighted-vote-operation:' || p_user_id::text || ':' || p_operation_id::text, 0
  ));

  -- Lock the target against concurrent deletion before the per-user revision.
  SELECT id INTO v_post_id
    FROM public.posts WHERE id = p_target_id FOR SHARE;

  IF v_post_id IS NULL THEN
    RAISE EXCEPTION 'Vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.weighted_vote_revisions(user_id, target_type, target_id)
    VALUES (p_user_id, p_target_type, p_target_id)
    ON CONFLICT (user_id, target_type, target_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = p_target_type
      AND target_id = p_target_id
    FOR UPDATE;

  -- A completed operation is safe to replay after a lost response.
  SELECT * INTO v_previous
    FROM public.weighted_vote_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF v_previous.target_type IS DISTINCT FROM p_target_type
       OR v_previous.target_id IS DISTINCT FROM p_target_id
       OR v_previous.desired_direction IS DISTINCT FROM p_desired_direction
       OR v_previous.desired_tier IS DISTINCT FROM p_desired_tier
       OR v_previous.expected_revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Operation ID reused with different intent' USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'targetType', p_target_type,
      'targetId', p_target_id,
      'revision', v_previous.result_revision,
      'direction', v_previous.desired_direction,
      'tier', v_previous.desired_tier,
      'replayed', true
    );
  END IF;

  IF v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Vote version conflict' USING ERRCODE = '40001';
  END IF;

  SELECT count(*)::integer,
         min(reaction_type),
         min(tier),
         min(reaction_tier_source)
    INTO v_existing_count, v_existing_direction, v_existing_tier, v_existing_source
    FROM public.reactions
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_existing_count > 1 OR (
    v_existing_count = 1 AND (
      v_existing_source IS DISTINCT FROM 'explicit_choice'
      OR v_existing_tier IS NULL
      OR v_existing_tier NOT IN ('mouth', 'lunch', 'house', 'life')
    )
  ) THEN
    RAISE EXCEPTION 'Existing vote requires review' USING ERRCODE = '23514';
  END IF;

  -- Direction and confidence tier are both part of a selected position.
  -- Either change requires a separate removal operation before selection.
  IF v_existing_count = 1
     AND p_desired_direction IS NOT NULL
     AND (v_existing_direction IS DISTINCT FROM p_desired_direction OR v_existing_tier IS DISTINCT FROM p_desired_tier) THEN
    RAISE EXCEPTION 'Remove your current position before selecting another' USING ERRCODE = '23514';
  END IF;

  v_result_revision := v_revision;

  IF v_existing_count = 1 AND p_desired_direction IS NULL THEN
    DELETE FROM public.reactions
      WHERE target_type = p_target_type
        AND target_id = p_target_id
        AND user_id = p_user_id
        AND reaction_type IN ('upvote', 'downvote');

    UPDATE public.weighted_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id
        AND target_type = p_target_type
        AND target_id = p_target_id
      RETURNING revision INTO v_result_revision;

  ELSIF v_existing_count = 0 AND p_desired_direction IS NOT NULL THEN
    INSERT INTO public.reactions(
      target_type, target_id, user_id, reaction_type, tier, reaction_tier_source
    ) VALUES (
      p_target_type, p_target_id, p_user_id, p_desired_direction, p_desired_tier, 'explicit_choice'
    );

    UPDATE public.weighted_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id
        AND target_type = p_target_type
        AND target_id = p_target_id
      RETURNING revision INTO v_result_revision;
  END IF;

  -- Empty removal and repeated identical selection are recorded no-ops.
  INSERT INTO public.weighted_vote_operations(
    user_id, operation_id, target_type, target_id,
    desired_direction, desired_tier, expected_revision, result_revision
  ) VALUES (
    p_user_id, p_operation_id, p_target_type, p_target_id,
    p_desired_direction, p_desired_tier, p_expected_revision, v_result_revision
  );

  RETURN jsonb_build_object(
    'targetType', p_target_type,
    'targetId', p_target_id,
    'revision', v_result_revision,
    'direction', p_desired_direction,
    'tier', p_desired_tier,
    'replayed', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_weighted_reaction_state(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_weighted_reaction_two_step(uuid, text, text, text, text, bigint, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_weighted_reaction_state(uuid, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_weighted_reaction_two_step(uuid, text, text, text, text, bigint, uuid)
  TO service_role;

-- Binary comment votes with immutable position snapshots and default-off interlock.
-- PROPOSAL ONLY — NOT A DEPLOYABLE MIGRATION.
-- Binary comment voting and immutable position snapshots.
--
-- Prerequisites for a later reviewed migration:
--   * Reconcile the primary and staging migration histories and live function bodies.
--   * Verify that comments are written only through create_post_comment_idempotent.
--   * Verify the post weighted-vote RPC is the only writer of post reactions and
--     that it locks weighted_vote_revisions after locking the parent post.
--   * Take and restore-test an isolated staging backup.
--
-- Product contract:
--   * Original posts retain weighted reactions and tiers.
--   * Comments/replies have only upvote/downvote/remove. There is no comment tier
--     or comment vote weight.
--   * Author position is captured once when the comment is created.
--   * Voter position is captured when an active comment vote is created or changed.
--   * Position comes from exactly one parent-post reaction_type: upvote=agree,
--     downvote=disagree. No row or multiple conflicting rows means unknown (NULL).
--   * Tier and reaction_tier_source are deliberately not stored on comment votes.
--     A future tier diagnostic must use separate access-controlled storage.
--
-- Existing comments receive NULL/unknown snapshots. Their historic position must
-- not be reconstructed from today's reaction state.

-- Internal SECURITY DEFINER helpers live outside the exposed public schema.
-- Public RPCs are service_role-only and also validate the request JWT role.
CREATE SCHEMA IF NOT EXISTS tsrg_private;
REVOKE ALL ON SCHEMA tsrg_private FROM PUBLIC, anon, authenticated, service_role;

-- Database-side hard interlock. This source-owned constant remains false until
-- the real visibility/block/audience/moderation authorization primitive and
-- connected Supabase tests are approved. Tests may override it only in their
-- disposable database after separately asserting the default-off behavior.
CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT false;
$function$;

REVOKE ALL ON FUNCTION tsrg_private.binary_comment_vote_release_approved()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION tsrg_private.assert_service_role_request()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') IS DISTINCT FROM 'service_role'
     OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Privileged comment-vote request required'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION tsrg_private.assert_service_role_request()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.binary_comment_vote_release_approved()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.comment_author_position_snapshots (
  comment_id text PRIMARY KEY
    REFERENCES public.comments(id) ON DELETE CASCADE,
  author_position text
    CHECK (author_position IS NULL OR author_position IN ('agree', 'disagree')),
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.comment_vote_revisions (
  comment_id text NOT NULL
    REFERENCES public.comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (user_id, comment_id)
);

-- One current binary vote per user/comment. This table has no tier, confidence,
-- stake, weight, total, author snapshot or public voter identity.
CREATE TABLE public.comment_votes (
  comment_id text NOT NULL
    REFERENCES public.comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('upvote', 'downvote')),
  voter_parent_post_position text
    CHECK (
      voter_parent_post_position IS NULL
      OR voter_parent_post_position IN ('agree', 'disagree')
    ),
  revision bigint NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);

-- Operation receipts serialize retries and preserve the exact result/snapshot
-- of each completed request. They are private stance-related data and cascade
-- on account or comment deletion.
CREATE TABLE public.comment_vote_operations (
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  comment_id text NOT NULL
    REFERENCES public.comments(id) ON DELETE CASCADE,
  desired_direction text
    CHECK (desired_direction IS NULL OR desired_direction IN ('upvote', 'downvote')),
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  result_revision bigint NOT NULL CHECK (result_revision >= 0),
  result_direction text
    CHECK (result_direction IS NULL OR result_direction IN ('upvote', 'downvote')),
  result_voter_parent_post_position text
    CHECK (
      result_voter_parent_post_position IS NULL
      OR result_voter_parent_post_position IN ('agree', 'disagree')
    ),
  state_changed boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
);

CREATE INDEX comment_votes_comment_idx
  ON public.comment_votes(comment_id);

ALTER TABLE public.comment_author_position_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_vote_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_vote_operations ENABLE ROW LEVEL SECURITY;

-- No browser role or service-role client may query/mutate snapshot or vote
-- tables directly. SECURITY DEFINER functions below are the only interface.
REVOKE ALL ON TABLE public.comment_author_position_snapshots
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.comment_vote_revisions
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.comment_votes
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.comment_vote_operations
  FROM PUBLIC, anon, authenticated, service_role;

-- Shared capture helper. It serializes with the existing post-vote writer by
-- locking the same weighted_vote_revisions row in the same post->revision order.
-- Position is independent of tier provenance: direction is the explicit
-- agree/disagree choice; tiers are deliberately ignored here.
CREATE OR REPLACE FUNCTION tsrg_private.capture_parent_post_position(
  p_user_id uuid,
  p_post_id text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint;
  v_count integer := 0;
  v_direction text;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();

  IF p_user_id IS NULL OR p_post_id IS NULL OR p_post_id = '' THEN
    RAISE EXCEPTION 'Invalid position snapshot target' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = p_post_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Position snapshot post unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.weighted_vote_revisions(user_id, target_type, target_id)
    VALUES (p_user_id, 'post', p_post_id)
    ON CONFLICT (user_id, target_type, target_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.weighted_vote_revisions
    WHERE user_id = p_user_id
      AND target_type = 'post'
      AND target_id = p_post_id
    FOR UPDATE;

  SELECT count(*)::integer, min(reaction_type)
    INTO v_count, v_direction
    FROM public.reactions
    WHERE target_type = 'post'
      AND target_id = p_post_id
      AND user_id = p_user_id
      AND reaction_type IN ('upvote', 'downvote');

  IF v_count = 1 AND v_direction = 'upvote' THEN
    RETURN 'agree';
  ELSIF v_count = 1 AND v_direction = 'downvote' THEN
    RETURN 'disagree';
  END IF;

  -- No vote or ambiguous legacy state: preserve unknown, never infer a side.
  RETURN NULL;
END;
$function$;

-- The existing idempotent comment RPC inserts the comment once. This AFTER
-- INSERT trigger captures only on first creation; replaying the same stable ID
-- does not recompute or rewrite the snapshot.
CREATE OR REPLACE FUNCTION tsrg_private.capture_comment_author_position_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_position text;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();
  IF NOT tsrg_private.binary_comment_vote_release_approved() THEN
    -- Shared comment creation can continue without collecting position data.
    RETURN NEW;
  END IF;
  v_position := tsrg_private.capture_parent_post_position(NEW.user_id, NEW.post_id);

  INSERT INTO public.comment_author_position_snapshots(
    comment_id, author_position
  ) VALUES (
    NEW.id, v_position
  );

  RETURN NEW;
END;
$function$;

CREATE TRIGGER comments_capture_author_position
  AFTER INSERT ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION tsrg_private.capture_comment_author_position_snapshot();

-- Snapshots are append-only. Account/comment deletion can still cascade.
CREATE OR REPLACE FUNCTION tsrg_private.reject_comment_author_snapshot_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'Comment author position snapshots are immutable'
    USING ERRCODE = '23514';
END;
$function$;

CREATE TRIGGER comment_author_position_immutable
  BEFORE UPDATE ON public.comment_author_position_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION tsrg_private.reject_comment_author_snapshot_update();

CREATE OR REPLACE FUNCTION tsrg_private.reject_comment_vote_operation_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'Comment vote operation receipts are immutable'
    USING ERRCODE = '23514';
END;
$function$;

CREATE TRIGGER comment_vote_operation_immutable
  BEFORE UPDATE ON public.comment_vote_operations
  FOR EACH ROW
  EXECUTE FUNCTION tsrg_private.reject_comment_vote_operation_update();

-- Read only the authenticated account's own binary comment-vote state.
-- Neither snapshots nor aggregate counts are returned.
CREATE OR REPLACE FUNCTION public.get_own_binary_comment_vote(
  p_user_id uuid,
  p_comment_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_revision bigint := 0;
  v_direction text;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();
  IF NOT tsrg_private.binary_comment_vote_release_approved() THEN
    RAISE EXCEPTION 'Binary comment voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL
     OR p_comment_id IS NULL
     OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$' THEN
    RAISE EXCEPTION 'Invalid comment vote target' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.comments
    WHERE id = p_comment_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT revision INTO v_revision
    FROM public.comment_vote_revisions
    WHERE user_id = p_user_id AND comment_id = p_comment_id;
  v_revision := coalesce(v_revision, 0);

  SELECT direction INTO v_direction
    FROM public.comment_votes
    WHERE user_id = p_user_id AND comment_id = p_comment_id;

  RETURN jsonb_build_object(
    'commentId', p_comment_id,
    'revision', v_revision,
    'direction', v_direction
  );
END;
$function$;

-- Desired-state mutation:
--   'upvote'/'downvote' => create or switch the one active binary vote.
--   NULL                => remove the active vote.
-- Successful retries with the same operation ID and payload replay the stored
-- result. A reused operation ID with another payload is a conflict. A stale
-- revision is a CAS conflict. Identical desired state is a recorded no-op.
CREATE OR REPLACE FUNCTION public.set_binary_comment_vote(
  p_user_id uuid,
  p_comment_id text,
  p_desired_direction text,
  p_expected_revision bigint,
  p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_post_id text;
  v_comment_author_id uuid;
  v_revision bigint;
  v_result_revision bigint;
  v_current_direction text;
  v_current_position text;
  v_result_direction text;
  v_result_position text;
  v_previous public.comment_vote_operations%ROWTYPE;
  v_state_changed boolean := false;
BEGIN
  PERFORM tsrg_private.assert_service_role_request();
  IF NOT tsrg_private.binary_comment_vote_release_approved() THEN
    RAISE EXCEPTION 'Binary comment voting is not approved for release'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL
     OR p_comment_id IS NULL
     OR p_comment_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_operation_id IS NULL
     OR NOT (
       p_desired_direction IS NULL
       OR p_desired_direction IN ('upvote', 'downvote')
     ) THEN
    RAISE EXCEPTION 'Invalid binary comment vote request' USING ERRCODE = '22023';
  END IF;

  -- Match the established comment lifecycle lock order: post, then comment.
  -- The initial lookup is not a lock; the locked re-read validates the row.
  SELECT post_id INTO v_post_id
    FROM public.comments
    WHERE id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM public.posts WHERE id = v_post_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment parent post unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT user_id INTO v_comment_author_id
    FROM public.comments
    WHERE id = p_comment_id
      AND post_id = v_post_id
      AND deleted_at IS NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment vote target unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF v_comment_author_id = p_user_id THEN
    RAISE EXCEPTION 'Self-voting on a comment is not allowed' USING ERRCODE = '42501';
  END IF;

  -- RELEASE BLOCKER: the centralized transactional visibility/audience/Circle,
  -- two-way block, moderation and account-eligibility authorization primitive
  -- must run here before replay lookup. It is not represented in the verified
  -- schema yet, so the source and SQL release interlocks must remain false.
  -- Resolve and lock the current target before replay so deleted/tombstoned
  -- comments cannot reveal a prior operation receipt.
  -- Same user + operation ID serializes retries even when a buggy client
  -- submits that ID concurrently for different comments.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'binary-comment-vote-operation:' || p_user_id::text || ':' || p_operation_id::text, 0
  ));

  SELECT * INTO v_previous
    FROM public.comment_vote_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF v_previous.comment_id IS DISTINCT FROM p_comment_id
       OR v_previous.desired_direction IS DISTINCT FROM p_desired_direction
       OR v_previous.expected_revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Comment vote operation ID reused with different intent'
        USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'commentId', p_comment_id,
      'revision', v_previous.result_revision,
      'direction', v_previous.result_direction,
      'replayed', true
    );
  END IF;

  INSERT INTO public.comment_vote_revisions(user_id, comment_id)
    VALUES (p_user_id, p_comment_id)
    ON CONFLICT (user_id, comment_id) DO NOTHING;

  SELECT revision INTO v_revision
    FROM public.comment_vote_revisions
    WHERE user_id = p_user_id AND comment_id = p_comment_id
    FOR UPDATE;

  IF v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Comment vote revision conflict' USING ERRCODE = '40001';
  END IF;

  SELECT direction, voter_parent_post_position
    INTO v_current_direction, v_current_position
    FROM public.comment_votes
    WHERE user_id = p_user_id AND comment_id = p_comment_id
    FOR UPDATE;

  -- Product rule: an existing direction cannot be changed in one operation.
  -- Remove first, then submit a separate operation selecting the other side.
  IF v_current_direction IS NOT NULL
     AND p_desired_direction IS NOT NULL
     AND v_current_direction IS DISTINCT FROM p_desired_direction THEN
    RAISE EXCEPTION 'Remove your current comment vote before changing direction'
      USING ERRCODE = 'P1001';
  END IF;

  IF v_current_direction IS NOT DISTINCT FROM p_desired_direction THEN
    -- Same desired state is a no-op. In particular, a later edit to the
    -- user's parent-post position does not rewrite an existing vote snapshot.
    v_result_revision := v_revision;
    v_result_direction := v_current_direction;
    v_result_position := v_current_position;
  ELSIF p_desired_direction IS NULL THEN
    DELETE FROM public.comment_votes
      WHERE user_id = p_user_id AND comment_id = p_comment_id;

    UPDATE public.comment_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id AND comment_id = p_comment_id
      RETURNING revision INTO v_result_revision;

    v_result_direction := NULL;
    v_result_position := NULL;
    v_state_changed := true;
  ELSE
    -- The helper locks the same per-user/post revision row as the weighted
    -- post-vote RPC, so the snapshot is consistent with the vote state at this
    -- transaction's serialization point.
    v_result_position := tsrg_private.capture_parent_post_position(p_user_id, v_post_id);

    UPDATE public.comment_vote_revisions
      SET revision = revision + 1
      WHERE user_id = p_user_id AND comment_id = p_comment_id
      RETURNING revision INTO v_result_revision;

    INSERT INTO public.comment_votes(
      comment_id, user_id, direction, voter_parent_post_position,
      revision, created_at, updated_at
    ) VALUES (
      p_comment_id, p_user_id, p_desired_direction, v_result_position,
      v_result_revision, now(), now()
    )
    ON CONFLICT (comment_id, user_id) DO UPDATE SET
      direction = EXCLUDED.direction,
      voter_parent_post_position = EXCLUDED.voter_parent_post_position,
      revision = EXCLUDED.revision,
      updated_at = EXCLUDED.updated_at;

    v_result_direction := p_desired_direction;
    v_state_changed := true;
  END IF;

  INSERT INTO public.comment_vote_operations(
    user_id, operation_id, comment_id, desired_direction,
    expected_revision, result_revision, result_direction,
    result_voter_parent_post_position, state_changed
  ) VALUES (
    p_user_id, p_operation_id, p_comment_id, p_desired_direction,
    p_expected_revision, v_result_revision, v_result_direction,
    v_result_position, v_state_changed
  );

  RETURN jsonb_build_object(
    'commentId', p_comment_id,
    'revision', v_result_revision,
    'direction', v_result_direction,
    'replayed', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION tsrg_private.assert_service_role_request()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.capture_parent_post_position(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.capture_comment_author_position_snapshot()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.reject_comment_author_snapshot_update()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tsrg_private.reject_comment_vote_operation_update()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_own_binary_comment_vote(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_binary_comment_vote(uuid, text, text, bigint, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.get_own_binary_comment_vote(uuid, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_binary_comment_vote(uuid, text, text, bigint, uuid)
  TO service_role;


-- Keep the primary project's legacy is_deleted field consistent while
-- the API and clients transition to deleted_at. Fresh schema versions without
-- is_deleted do not install this compatibility trigger.
CREATE SCHEMA IF NOT EXISTS private;
CREATE OR REPLACE FUNCTION private.sync_comment_legacy_delete_flag_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NOT NULL THEN
      NEW.is_deleted := true;
    ELSIF NEW.is_deleted IS TRUE THEN
      NEW.deleted_at := now();
    ELSE
      NEW.is_deleted := false;
      NEW.deleted_at := NULL;
    END IF;
  ELSIF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    NEW.is_deleted := NEW.deleted_at IS NOT NULL;
  ELSIF NEW.is_deleted IS DISTINCT FROM OLD.is_deleted THEN
    NEW.deleted_at := CASE WHEN NEW.is_deleted THEN COALESCE(OLD.deleted_at, now()) ELSE NULL END;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION private.sync_comment_legacy_delete_flag_v1()
  FROM PUBLIC, anon, authenticated, service_role;
DO $comment_compat_trigger$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='comments' AND column_name='is_deleted'
  ) THEN
    DROP TRIGGER IF EXISTS comments_sync_legacy_delete_flag_v1 ON public.comments;
    CREATE TRIGGER comments_sync_legacy_delete_flag_v1
      BEFORE INSERT OR UPDATE OF deleted_at, is_deleted ON public.comments
      FOR EACH ROW EXECUTE FUNCTION private.sync_comment_legacy_delete_flag_v1();
  END IF;
END $comment_compat_trigger$;


COMMIT;
