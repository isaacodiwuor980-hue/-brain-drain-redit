-- PROPOSAL ONLY: private-by-default post audiences, trusted moderation,
-- a shared fail-closed authorization predicate, persistent TSRG snapshots,
-- and source-versioned domain expertise evidence.
-- Do not apply until primary/staging migration histories are reconciled and
-- this migration is rehearsed against both actual Supabase schema variants.
-- Existing posts become private; all posts start pending moderation.
-- Live feed, Circle publishing and TSRG remain source-gated off.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Post audience and Circle association
-- ---------------------------------------------------------------------------

ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS visibility text;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS community_id text;

UPDATE public.posts SET visibility = 'private' WHERE visibility IS NULL;
ALTER TABLE public.posts ALTER COLUMN visibility SET DEFAULT 'private';
ALTER TABLE public.posts ALTER COLUMN visibility SET NOT NULL;

DO $audience_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.posts'::regclass
      AND conname = 'posts_visibility_v1_check'
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT posts_visibility_v1_check
      CHECK (visibility IN ('private', 'public', 'circle')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.posts'::regclass
      AND conname = 'posts_circle_scope_v1_check'
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT posts_circle_scope_v1_check
      CHECK ((visibility = 'circle') = (community_id IS NOT NULL)) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.posts'::regclass
      AND conname = 'posts_community_id_v1_fkey'
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT posts_community_id_v1_fkey
      FOREIGN KEY (community_id) REFERENCES public.communities(id)
      ON DELETE RESTRICT NOT VALID;
  END IF;
END
$audience_constraints$;

ALTER TABLE public.posts VALIDATE CONSTRAINT posts_visibility_v1_check;
ALTER TABLE public.posts VALIDATE CONSTRAINT posts_circle_scope_v1_check;
ALTER TABLE public.posts VALIDATE CONSTRAINT posts_community_id_v1_fkey;

CREATE INDEX IF NOT EXISTS idx_posts_visibility_created_id_v1
  ON public.posts (visibility, created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_posts_author_visibility_created_v1
  ON public.posts (user_id, visibility, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_circle_created_v1
  ON public.posts (community_id, created_at DESC)
  WHERE community_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Two-way blocks and moderation ledger
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CONSTRAINT user_blocks_not_self_v1_check CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_blocker_v1
  ON public.user_blocks (blocked_id, blocker_id);

CREATE TABLE IF NOT EXISTS public.post_moderation_state (
  post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'visible', 'hidden', 'deleted')),
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason_code text CHECK (reason_code IS NULL OR length(reason_code) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_post_moderation_status_updated_v1
  ON public.post_moderation_state (status, updated_at DESC);

INSERT INTO public.post_moderation_state(post_id, status)
SELECT id, 'pending' FROM public.posts
ON CONFLICT (post_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.seed_post_moderation_state_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $seed_moderation$
BEGIN
  INSERT INTO public.post_moderation_state(post_id, status)
  VALUES (NEW.id, 'pending')
  ON CONFLICT (post_id) DO NOTHING;
  RETURN NEW;
END
$seed_moderation$;

DROP TRIGGER IF EXISTS posts_seed_moderation_state_v1 ON public.posts;
CREATE TRIGGER posts_seed_moderation_state_v1
AFTER INSERT ON public.posts
FOR EACH ROW EXECUTE FUNCTION public.seed_post_moderation_state_v1();

-- ---------------------------------------------------------------------------
-- Idempotent receipt table. Primary lacks this table; staging already has the
-- compatible base shape. The v2 constraint tightens its active/deleted states.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.post_creation_receipts (
  post_id text PRIMARY KEY CHECK (post_id ~ '^[A-Za-z0-9_-]{1,120}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  fingerprint text,
  state text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT post_creation_receipts_state_v2_check CHECK (
    (state = 'created' AND fingerprint IS NOT NULL AND fingerprint ~ '^[0-9a-f]{64}$' AND deleted_at IS NULL)
    OR (state = 'deleted' AND fingerprint IS NULL AND deleted_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS post_creation_receipts_user_id_idx
  ON public.post_creation_receipts (user_id);

DO $receipt_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.post_creation_receipts'::regclass
      AND conname = 'post_creation_receipts_state_v2_check'
  ) THEN
    ALTER TABLE public.post_creation_receipts
      ADD CONSTRAINT post_creation_receipts_state_v2_check CHECK (
        (state = 'created' AND fingerprint IS NOT NULL AND fingerprint ~ '^[0-9a-f]{64}$' AND deleted_at IS NULL)
        OR (state = 'deleted' AND fingerprint IS NULL AND deleted_at IS NOT NULL)
      ) NOT VALID;
  END IF;
END
$receipt_constraints$;
ALTER TABLE public.post_creation_receipts VALIDATE CONSTRAINT post_creation_receipts_state_v2_check;

-- ---------------------------------------------------------------------------
-- Domain-specific evidence. No raw comment text, clicks or reaction totals.
-- Brier calibration is unknown until 20 resolved binary predictions.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.tsrg_domain_evidence_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  domain_key text NOT NULL CHECK (domain_key ~ '^[a-z0-9][a-z0-9._:-]{0,79}$'),
  event_type text NOT NULL CHECK (event_type IN (
    'prediction_resolved',
    'task_solution_verified',
    'claim_resolution',
    'correction_accepted'
  )),
  source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 80),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  verification_method text NOT NULL CHECK (verification_method IN (
    'automated_rubric', 'human_adjudication', 'artifact_verified', 'external_outcome'
  )),
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  rubric_version text,
  resolution text CHECK (resolution IN (
    'verified', 'contested_unresolved', 'debunked', 'incorrect_honest'
  )),
  prediction_probability numeric(6,5) CHECK (prediction_probability BETWEEN 0 AND 1),
  resolved_outcome numeric(6,5) CHECK (resolved_outcome BETWEEN 0 AND 1),
  outcome_value numeric(6,5) CHECK (outcome_value BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  idempotency_key uuid NOT NULL,
  CONSTRAINT tsrg_evidence_not_self_verified_v1_check
    CHECK (verified_by IS NULL OR verified_by <> user_id),
  CONSTRAINT tsrg_evidence_human_verifier_v1_check
    CHECK (verification_method <> 'human_adjudication' OR verified_by IS NOT NULL),
  CONSTRAINT tsrg_evidence_event_shape_v1_check CHECK (
    (
      event_type = 'prediction_resolved'
      AND prediction_probability IS NOT NULL
      AND resolved_outcome IS NOT NULL
      AND resolved_outcome IN (0, 1)
      AND resolved_at IS NOT NULL
      AND resolution IS NULL
      AND outcome_value IS NULL
    )
    OR (
      event_type = 'task_solution_verified'
      AND rubric_version IS NOT NULL
      AND length(rubric_version) BETWEEN 1 AND 80
      AND outcome_value IS NOT NULL
      AND prediction_probability IS NULL
      AND resolved_outcome IS NULL
      AND resolution IS NULL
    )
    OR (
      event_type = 'claim_resolution'
      AND resolution IS NOT NULL
      AND prediction_probability IS NULL
      AND resolved_outcome IS NULL
      AND outcome_value IS NULL
    )
    OR (
      event_type = 'correction_accepted'
      AND prediction_probability IS NULL
      AND resolved_outcome IS NULL
      AND outcome_value IS NULL
      AND resolution IS NULL
    )
  ),
  CONSTRAINT tsrg_evidence_idempotency_v1_unique
    UNIQUE (user_id, domain_key, idempotency_key),
  CONSTRAINT tsrg_evidence_source_version_v1_unique
    UNIQUE (user_id, domain_key, event_type, source_id, source_version)
);
CREATE INDEX IF NOT EXISTS idx_tsrg_domain_evidence_user_domain_type_v1
  ON public.tsrg_domain_evidence_events (user_id, domain_key, event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tsrg_domain_evidence_domain_resolved_v1
  ON public.tsrg_domain_evidence_events (domain_key, event_type, resolved_at DESC);

CREATE VIEW private.tsrg_domain_expertise_v1
WITH (security_invoker = true)
AS
SELECT
  evidence.user_id,
  evidence.domain_key,
  count(*) FILTER (WHERE evidence.event_type = 'prediction_resolved')::integer
    AS resolved_prediction_count,
  CASE
    WHEN count(*) FILTER (WHERE evidence.event_type = 'prediction_resolved') >= 20
    THEN round(
      avg(power(evidence.prediction_probability - evidence.resolved_outcome, 2))
        FILTER (WHERE evidence.event_type = 'prediction_resolved')::numeric,
      6
    )
    ELSE NULL
  END AS calibrated_brier_score,
  count(*) FILTER (WHERE evidence.event_type = 'task_solution_verified')::integer
    AS verified_solution_count,
  count(*) FILTER (
    WHERE evidence.event_type = 'claim_resolution' AND evidence.resolution = 'verified'
  )::integer AS verified_claim_count,
  count(*) FILTER (
    WHERE evidence.event_type = 'claim_resolution' AND evidence.resolution = 'debunked'
  )::integer AS debunked_claim_count,
  count(*) FILTER (
    WHERE evidence.event_type = 'claim_resolution' AND evidence.resolution = 'contested_unresolved'
  )::integer AS contested_claim_count,
  count(*) FILTER (
    WHERE evidence.event_type = 'claim_resolution' AND evidence.resolution = 'incorrect_honest'
  )::integer AS incorrect_honest_claim_count,
  count(*) FILTER (WHERE evidence.event_type = 'correction_accepted')::integer
    AS accepted_correction_count,
  count(DISTINCT evidence.verified_by)::integer AS distinct_verifiers,
  max(evidence.created_at) AS last_evidence_at
FROM public.tsrg_domain_evidence_events evidence
GROUP BY evidence.user_id, evidence.domain_key;

REVOKE ALL ON TABLE private.tsrg_domain_expertise_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA private TO service_role;
GRANT SELECT ON TABLE private.tsrg_domain_expertise_v1 TO service_role;

-- ---------------------------------------------------------------------------
-- Audience-aware, idempotent post creation. All new posts are pending until
-- an authorized moderation decision. Circle membership is checked on create.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_post_with_audience_idempotent_v1(
  p_post_id text,
  p_user_id uuid,
  p_topic_id text,
  p_content text,
  p_tags text[],
  p_post_type text,
  p_event jsonb,
  p_visibility text,
  p_community_id text,
  p_fingerprint text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_post$
DECLARE
  saved public.posts%ROWTYPE;
  receipt public.post_creation_receipts%ROWTYPE;
BEGIN
  IF p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_user_id IS NULL
     OR p_topic_id IS NULL OR p_topic_id !~ '^[A-Za-z0-9_-]{1,80}$'
     OR p_content IS NULL OR length(btrim(p_content)) NOT BETWEEN 1 AND 10000
     OR p_tags IS NULL OR cardinality(p_tags) > 10
     OR array_position(p_tags, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_tags) AS tag WHERE length(btrim(tag)) NOT BETWEEN 1 AND 40)
     OR p_post_type IS NULL OR p_post_type NOT IN ('post', 'question', 'answer', 'note')
     OR (p_event IS NOT NULL AND jsonb_typeof(p_event) <> 'object')
     OR p_visibility IS NULL OR p_visibility NOT IN ('private', 'public', 'circle')
     OR (p_visibility = 'circle' AND p_community_id IS NULL)
     OR (p_visibility <> 'circle' AND p_community_id IS NOT NULL)
     OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION 'Invalid post data' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users author
    WHERE author.id = p_user_id
      AND author.deleted_at IS NULL
      AND (author.banned_until IS NULL OR author.banned_until <= now())
      AND author.is_anonymous IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Post author unavailable' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_post_id, 0));

  SELECT * INTO receipt
  FROM public.post_creation_receipts
  WHERE post_id = p_post_id
  FOR UPDATE;

  IF FOUND THEN
    IF receipt.user_id <> p_user_id
       OR receipt.state <> 'created'
       OR receipt.fingerprint IS DISTINCT FROM p_fingerprint
    THEN
      RAISE EXCEPTION 'Post ID has already been consumed' USING ERRCODE = '23505';
    END IF;

    SELECT * INTO saved FROM public.posts WHERE id = p_post_id;
    IF NOT FOUND OR saved.user_id <> p_user_id THEN
      RAISE EXCEPTION 'Post creation receipt does not match a live post' USING ERRCODE = '23505';
    END IF;

    RETURN to_jsonb(saved) || jsonb_build_object('replayed', true);
  END IF;

  IF p_visibility = 'circle' AND NOT EXISTS (
    SELECT 1
    FROM public.community_members membership
    JOIN public.communities community ON community.id = membership.community_id
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_user_id
      AND (
        NOT (to_jsonb(membership) ? 'membership_status')
        OR to_jsonb(membership)->>'membership_status' = 'active'
      )
      AND (
        NOT (to_jsonb(community) ? 'is_active')
        OR to_jsonb(community)->>'is_active' = 'true'
      )
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.post_creation_receipts(post_id, user_id, fingerprint, state)
  VALUES (p_post_id, p_user_id, p_fingerprint, 'created');

  INSERT INTO public.posts (
    id, user_id, topic_id, content, tags, post_type, event,
    media_urls, brain_id, created_at, visibility, community_id
  )
  VALUES (
    p_post_id, p_user_id, p_topic_id, btrim(p_content), p_tags, p_post_type,
    p_event, ARRAY[]::text[], NULL, now(), p_visibility, p_community_id
  )
  RETURNING * INTO saved;

  RETURN to_jsonb(saved) || jsonb_build_object('replayed', false);
END
$create_post$;

-- ---------------------------------------------------------------------------
-- Single source of truth for visibility. Candidate queries and every snapshot
-- page use this predicate, so a saved ordering never becomes saved permission.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.can_view_post_v1(
  p_post_id text,
  p_viewer_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $can_view_post$
  SELECT EXISTS (
    SELECT 1
    FROM public.posts post
    JOIN auth.users author ON author.id = post.user_id
    JOIN public.post_moderation_state moderation ON moderation.post_id = post.id
    WHERE post.id = p_post_id
      AND author.deleted_at IS NULL
      AND (author.banned_until IS NULL OR author.banned_until <= now())
      AND author.is_anonymous IS NOT TRUE
      AND (
        p_viewer_id IS NULL
        OR EXISTS (
          SELECT 1 FROM auth.users viewer
          WHERE viewer.id = p_viewer_id
            AND viewer.deleted_at IS NULL
            AND (viewer.banned_until IS NULL OR viewer.banned_until <= now())
            AND viewer.is_anonymous IS NOT TRUE
        )
      )
      AND (
        (post.user_id = p_viewer_id AND moderation.status IN ('pending', 'visible'))
        OR (
          moderation.status = 'visible'
          AND (
            post.visibility = 'public'
            OR (
              post.visibility = 'circle'
              AND p_viewer_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM public.community_members membership
                JOIN public.communities community ON community.id = membership.community_id
                WHERE membership.community_id = post.community_id
                  AND membership.user_id = p_viewer_id
                  AND (
                    NOT (to_jsonb(membership) ? 'membership_status')
                    OR to_jsonb(membership)->>'membership_status' = 'active'
                  )
                  AND (
                    NOT (to_jsonb(community) ? 'is_active')
                    OR to_jsonb(community)->>'is_active' = 'true'
                  )
              )
            )
          )
        )
      )
      AND (
        p_viewer_id IS NULL
        OR post.user_id = p_viewer_id
        OR NOT EXISTS (
          SELECT 1 FROM public.user_blocks block_edge
          WHERE (block_edge.blocker_id = p_viewer_id AND block_edge.blocked_id = post.user_id)
             OR (block_edge.blocker_id = post.user_id AND block_edge.blocked_id = p_viewer_id)
        )
      )
  )
$can_view_post$;

REVOKE ALL ON FUNCTION private.can_view_post_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Narrow service-role candidate query. The API passes the UUID obtained from
-- verified Auth middleware; never accept a client-supplied viewer_id.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_tsrg_feed_candidates_v1(
  p_viewer_id uuid,
  p_topic_id text DEFAULT NULL,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id text DEFAULT NULL,
  p_limit integer DEFAULT 200
)
RETURNS TABLE (
  id text,
  user_id uuid,
  topic_id text,
  content text,
  tags text[],
  post_type text,
  event jsonb,
  media_urls text[],
  brain_id text,
  repost_count integer,
  created_at timestamptz,
  comment_count integer,
  topic_name text,
  author_display_name text,
  author_avatar_url text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $candidate_query$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 OR
     ((p_after_created_at IS NULL) <> (p_after_id IS NULL)) THEN
    RAISE EXCEPTION 'Invalid TSRG candidate query' USING ERRCODE = '22023';
  END IF;

  IF p_viewer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM auth.users viewer
    WHERE viewer.id = p_viewer_id
      AND viewer.deleted_at IS NULL
      AND (viewer.banned_until IS NULL OR viewer.banned_until <= now())
      AND viewer.is_anonymous IS NOT TRUE
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    post.id,
    post.user_id,
    post.topic_id,
    post.content,
    post.tags,
    post.post_type,
    post.event,
    post.media_urls,
    post.brain_id,
    post.repost_count,
    post.created_at,
    post.comment_count,
    topic.name,
    profile.display_name,
    profile.avatar_url
  FROM public.posts post
  LEFT JOIN public.topics topic ON topic.id = post.topic_id
  LEFT JOIN public.profiles profile ON profile.id = post.user_id
  WHERE private.can_view_post_v1(post.id, p_viewer_id)
    AND (p_topic_id IS NULL OR post.topic_id = p_topic_id)
    AND (
      p_after_created_at IS NULL
      OR post.created_at < p_after_created_at
      OR (post.created_at = p_after_created_at AND post.id > p_after_id)
    )
  ORDER BY post.created_at DESC, post.id ASC
  LIMIT p_limit;
END
$candidate_query$;

-- ---------------------------------------------------------------------------
-- Persistent per-viewer snapshot storage
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.tsrg_feed_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (length(request_hash) = 32),
  scorer_version text NOT NULL CHECK (length(scorer_version) BETWEEN 1 AND 80),
  allocator_version text NOT NULL CHECK (length(allocator_version) BETWEEN 1 AND 80),
  seed bigint NOT NULL CHECK (seed BETWEEN 0 AND 4294967295),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT tsrg_feed_snapshot_expiry_v1_check CHECK (expires_at > created_at),
  CONSTRAINT tsrg_feed_snapshot_request_v1_unique UNIQUE (viewer_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_tsrg_feed_snapshots_viewer_expiry_v1
  ON public.tsrg_feed_snapshots (viewer_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS public.tsrg_feed_snapshot_items (
  snapshot_id uuid NOT NULL REFERENCES public.tsrg_feed_snapshots(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  bucket text NOT NULL CHECK (bucket IN ('top', 'rising', 'fairness', 'discovery')),
  PRIMARY KEY (snapshot_id, position),
  CONSTRAINT tsrg_feed_snapshot_unique_post_v1 UNIQUE (snapshot_id, post_id)
);
CREATE INDEX IF NOT EXISTS idx_tsrg_snapshot_items_post_v1
  ON public.tsrg_feed_snapshot_items (post_id);

-- Atomic, idempotent snapshot materialization. The selected candidates are
-- rechecked through the shared authorization predicate before persistence.
CREATE OR REPLACE FUNCTION public.create_tsrg_feed_snapshot_v1(
  p_viewer_id uuid,
  p_request_id uuid,
  p_scorer_version text,
  p_allocator_version text,
  p_seed bigint,
  p_expires_at timestamptz,
  p_items jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $create_snapshot$
DECLARE
  v_count integer;
  v_eligible_count integer;
  v_hash text;
  v_snapshot_id uuid;
  v_existing_hash text;
BEGIN
  IF p_viewer_id IS NULL OR p_request_id IS NULL OR
     p_scorer_version IS NULL OR length(p_scorer_version) NOT BETWEEN 1 AND 80 OR
     p_allocator_version IS NULL OR length(p_allocator_version) NOT BETWEEN 1 AND 80 OR
     p_seed IS NULL OR p_seed < 0 OR p_seed > 4294967295 OR
     p_expires_at IS NULL OR p_expires_at <= now() OR p_expires_at > now() + interval '15 minutes' OR
     p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Invalid TSRG snapshot request' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'TSRG snapshot is too large' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users viewer
    WHERE viewer.id = p_viewer_id
      AND viewer.deleted_at IS NULL
      AND (viewer.banned_until IS NULL OR viewer.banned_until <= now())
      AND viewer.is_anonymous IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'TSRG snapshot viewer unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_count
  FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text);

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)
    WHERE item.position IS NULL OR item.position < 0
      OR item.post_id IS NULL OR item.post_id = ''
      OR item.bucket IS NULL OR item.bucket NOT IN ('top', 'rising', 'fairness', 'discovery')
  ) OR (
    v_count > 0 AND (
      (SELECT count(DISTINCT position) FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)) <> v_count
      OR (SELECT count(DISTINCT post_id) FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)) <> v_count
      OR (SELECT min(position) FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)) <> 0
      OR (SELECT max(position) FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)) <> v_count - 1
    )
  ) THEN
    RAISE EXCEPTION 'Invalid TSRG snapshot item set' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_eligible_count
  FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)
  JOIN public.get_tsrg_feed_candidates_v1(p_viewer_id, NULL, NULL, NULL, 200) candidate
    ON candidate.id = item.post_id;

  IF v_eligible_count <> v_count THEN
    RAISE EXCEPTION 'TSRG snapshot candidates are no longer eligible' USING ERRCODE = '42501';
  END IF;

  -- Expiry is intentionally excluded so retries with the same request ID and
  -- unchanged selection return the original snapshot and its original expiry.
  v_hash := md5(concat_ws('|', p_scorer_version, p_allocator_version, p_seed::text, p_items::text));

  INSERT INTO public.tsrg_feed_snapshots(
    viewer_id, request_id, request_hash, scorer_version, allocator_version, seed, expires_at
  )
  VALUES (
    p_viewer_id, p_request_id, v_hash, p_scorer_version, p_allocator_version, p_seed, p_expires_at
  )
  ON CONFLICT (viewer_id, request_id) DO NOTHING
  RETURNING id INTO v_snapshot_id;

  IF v_snapshot_id IS NULL THEN
    SELECT id, request_hash INTO v_snapshot_id, v_existing_hash
    FROM public.tsrg_feed_snapshots
    WHERE viewer_id = p_viewer_id AND request_id = p_request_id;
    IF v_existing_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION 'TSRG snapshot idempotency key reused with different request' USING ERRCODE = '23505';
    END IF;
    RETURN v_snapshot_id;
  END IF;

  INSERT INTO public.tsrg_feed_snapshot_items(snapshot_id, position, post_id, bucket)
  SELECT v_snapshot_id, item.position, item.post_id, item.bucket
  FROM jsonb_to_recordset(p_items) AS item(position integer, post_id text, bucket text)
  ORDER BY item.position;

  RETURN v_snapshot_id;
END
$create_snapshot$;

-- Every page rechecks current authorization. Revoked items are skipped without
-- revealing IDs/counts; the bounded scan cursor advances across revoked rows.
CREATE OR REPLACE FUNCTION public.read_tsrg_feed_snapshot_page_v1(
  p_viewer_id uuid,
  p_snapshot_id uuid,
  p_after_position integer DEFAULT -1,
  p_limit integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $read_snapshot$
DECLARE
  v_expires_at timestamptz;
  v_scan_through integer;
  v_items jsonb;
  v_has_more boolean;
BEGIN
  IF p_viewer_id IS NULL OR p_snapshot_id IS NULL OR
     p_after_position IS NULL OR p_after_position < -1 OR
     p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'Invalid TSRG snapshot page request' USING ERRCODE = '22023';
  END IF;

  SELECT snapshot.expires_at INTO v_expires_at
  FROM public.tsrg_feed_snapshots snapshot
  WHERE snapshot.id = p_snapshot_id AND snapshot.viewer_id = p_viewer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TSRG snapshot not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_expires_at <= now() THEN
    RAISE EXCEPTION 'TSRG snapshot expired' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users viewer
    WHERE viewer.id = p_viewer_id
      AND viewer.deleted_at IS NULL
      AND (viewer.banned_until IS NULL OR viewer.banned_until <= now())
      AND viewer.is_anonymous IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'TSRG snapshot viewer unavailable' USING ERRCODE = '42501';
  END IF;

  WITH page_window AS MATERIALIZED (
    SELECT item.position, item.bucket, item.post_id
    FROM public.tsrg_feed_snapshot_items item
    WHERE item.snapshot_id = p_snapshot_id AND item.position > p_after_position
    ORDER BY item.position
    LIMIT LEAST(p_limit * 4, 200)
  ),
  eligible AS (
    SELECT
      scanned.position,
      scanned.bucket,
      post.id,
      post.user_id,
      post.topic_id,
      post.content,
      post.tags,
      post.post_type,
      post.event,
      post.media_urls,
      post.brain_id,
      post.repost_count,
      post.created_at,
      post.comment_count,
      topic.name AS topic_name,
      profile.display_name AS author_display_name,
      profile.avatar_url AS author_avatar_url
    FROM page_window scanned
    JOIN public.posts post ON post.id = scanned.post_id
    LEFT JOIN public.topics topic ON topic.id = post.topic_id
    LEFT JOIN public.profiles profile ON profile.id = post.user_id
    WHERE private.can_view_post_v1(post.id, p_viewer_id)
  ),
  eligible_limited AS (
    SELECT * FROM eligible ORDER BY position LIMIT p_limit
  ),
  window_meta AS (
    SELECT COALESCE(max(position), p_after_position) AS scan_through
    FROM page_window
  ),
  eligible_meta AS (
    SELECT count(*) AS eligible_count FROM eligible
  ),
  scan_meta AS (
    SELECT CASE
      WHEN eligible_meta.eligible_count > p_limit
      THEN (SELECT max(position) FROM eligible_limited)
      ELSE window_meta.scan_through
    END AS scan_through
    FROM window_meta CROSS JOIN eligible_meta
  )
  SELECT
    scan_meta.scan_through,
    COALESCE(
      jsonb_agg(jsonb_build_object(
        'position', eligible_limited.position,
        'bucket', eligible_limited.bucket,
        'id', eligible_limited.id,
        'userId', eligible_limited.user_id,
        'topicId', eligible_limited.topic_id,
        'content', eligible_limited.content,
        'tags', eligible_limited.tags,
        'postType', eligible_limited.post_type,
        'event', eligible_limited.event,
        'mediaUrls', eligible_limited.media_urls,
        'brainId', eligible_limited.brain_id,
        'repostCount', eligible_limited.repost_count,
        'createdAt', eligible_limited.created_at,
        'commentCount', eligible_limited.comment_count,
        'topicName', eligible_limited.topic_name,
        'authorDisplayName', eligible_limited.author_display_name,
        'authorAvatarUrl', eligible_limited.author_avatar_url
      ) ORDER BY eligible_limited.position) FILTER (WHERE eligible_limited.id IS NOT NULL),
      '[]'::jsonb
    )
  INTO v_scan_through, v_items
  FROM scan_meta
  LEFT JOIN eligible_limited ON true
  GROUP BY scan_meta.scan_through;

  SELECT EXISTS (
    SELECT 1 FROM public.tsrg_feed_snapshot_items item
    WHERE item.snapshot_id = p_snapshot_id AND item.position > v_scan_through
  ) INTO v_has_more;

  RETURN jsonb_build_object(
    'snapshotId', p_snapshot_id,
    'expiresAt', v_expires_at,
    'items', v_items,
    'nextPosition', v_scan_through,
    'hasMore', v_has_more
  );
END
$read_snapshot$;

-- ---------------------------------------------------------------------------
-- Server-only grants and function execution boundaries
-- ---------------------------------------------------------------------------

DO $server_owned$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'user_blocks',
    'post_moderation_state',
    'post_creation_receipts',
    'tsrg_domain_evidence_events',
    'tsrg_feed_snapshots',
    'tsrg_feed_snapshot_items'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', table_name);
    IF table_name = 'tsrg_domain_evidence_events' THEN
      -- Supabase default privileges may already grant broad service_role DML.
      -- Explicitly revoke mutation rights before granting the append-only API.
      EXECUTE format('REVOKE ALL ON public.%I FROM service_role', table_name);
      EXECUTE format('GRANT SELECT, INSERT ON public.%I TO service_role', table_name);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', table_name);
    END IF;
  END LOOP;
END
$server_owned$;

REVOKE ALL ON FUNCTION public.seed_post_moderation_state_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_post_moderation_state_v1() TO service_role;

REVOKE ALL ON FUNCTION public.create_post_with_audience_idempotent_v1(text,uuid,text,text,text[],text,jsonb,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_post_with_audience_idempotent_v1(text,uuid,text,text,text[],text,jsonb,text,text,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.get_tsrg_feed_candidates_v1(uuid,text,timestamptz,text,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tsrg_feed_candidates_v1(uuid,text,timestamptz,text,integer)
  TO service_role;

REVOKE ALL ON FUNCTION public.create_tsrg_feed_snapshot_v1(uuid,uuid,text,text,bigint,timestamptz,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_tsrg_feed_snapshot_v1(uuid,uuid,text,text,bigint,timestamptz,jsonb)
  TO service_role;

REVOKE ALL ON FUNCTION public.read_tsrg_feed_snapshot_page_v1(uuid,uuid,integer,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_tsrg_feed_snapshot_page_v1(uuid,uuid,integer,integer)
  TO service_role;

COMMENT ON FUNCTION public.get_tsrg_feed_candidates_v1(uuid,text,timestamptz,text,integer)
  IS 'Service-role-only, fail-closed feed candidate query. Caller must pass viewer UUID resolved from verified Supabase Auth middleware.';
COMMENT ON FUNCTION public.create_tsrg_feed_snapshot_v1(uuid,uuid,text,text,bigint,timestamptz,jsonb)
  IS 'Atomically persists a bounded viewer-owned TSRG snapshot after candidate authorization recheck.';
COMMENT ON FUNCTION public.read_tsrg_feed_snapshot_page_v1(uuid,uuid,integer,integer)
  IS 'Reads a viewer-owned snapshot page while rechecking current authorization for every post.';

COMMIT;
