-- PROPOSAL ONLY: private-by-default audiences and persistent TSRG snapshots.
-- Do not apply until primary/staging migration histories are reconciled and the
-- connected schema is rehearsed. Existing posts are intentionally made PRIVATE.
-- New posts inherit PRIVATE unless an authorized writer explicitly selects an
-- audience. This migration does not turn on shared feed or TSRG feature gates.

BEGIN;

ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS visibility text;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS community_id text;

-- Fail closed for every existing row, including rows with ambiguous legacy
-- community membership. No legacy post is silently published by migration.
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

CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CONSTRAINT user_blocks_not_self_v1_check CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_blocker_v1
  ON public.user_blocks (blocked_id, blocker_id);

-- Every new post starts pending moderation. Existing rows are backfilled as
-- pending; owners can still see their own private/pending drafts, but shared
-- candidates require an explicit visible decision.
CREATE TABLE IF NOT EXISTS public.post_moderation_state (
  post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'visible', 'hidden', 'deleted')),
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason_code text,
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

-- Narrow service-role candidate query. The API must pass the UUID obtained
-- from verified Auth middleware, never a viewer_id supplied by the client.
-- This SECURITY DEFINER function is intentionally service_role-only because
-- the current API client uses the service key. It still enforces every
-- eligibility predicate here, before ranking or returning candidate counts.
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
  JOIN auth.users author ON author.id = post.user_id
  JOIN public.post_moderation_state moderation ON moderation.post_id = post.id
  LEFT JOIN public.topics topic ON topic.id = post.topic_id
  LEFT JOIN public.profiles profile ON profile.id = post.user_id
  WHERE author.deleted_at IS NULL
    AND (author.banned_until IS NULL OR author.banned_until <= now())
    AND author.is_anonymous IS NOT TRUE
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
    AND (
      p_topic_id IS NULL OR post.topic_id = p_topic_id
    )
    AND (
      p_after_created_at IS NULL
      OR post.created_at < p_after_created_at
      OR (post.created_at = p_after_created_at AND post.id > p_after_id)
    )
  ORDER BY post.created_at DESC, post.id ASC
  LIMIT p_limit;
END
$candidate_query$;

REVOKE ALL ON FUNCTION public.seed_post_moderation_state_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_post_moderation_state_v1() TO service_role;
REVOKE ALL ON FUNCTION public.get_tsrg_feed_candidates_v1(uuid, text, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tsrg_feed_candidates_v1(uuid, text, timestamptz, text, integer)
  TO service_role;
COMMENT ON FUNCTION public.get_tsrg_feed_candidates_v1(uuid, text, timestamptz, text, integer)
  IS 'Service-role-only, fail-closed feed candidate query. Caller must pass the viewer UUID resolved from a verified Supabase Auth token. Authorization is applied before ranking.';

CREATE TABLE IF NOT EXISTS public.tsrg_feed_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  scorer_version text NOT NULL CHECK (length(scorer_version) BETWEEN 1 AND 80),
  allocator_version text NOT NULL CHECK (length(allocator_version) BETWEEN 1 AND 80),
  seed bigint NOT NULL CHECK (seed BETWEEN 0 AND 4294967295),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT tsrg_feed_snapshot_expiry_v1_check CHECK (expires_at > created_at)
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

-- All authorization and snapshot tables are server-owned. RLS is defense in depth; the API must
-- still re-check current authorization for every snapshot page because this
-- service's existing Supabase client uses the service role and bypasses RLS.
DO $server_owned$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'user_blocks',
    'tsrg_feed_snapshots',
    'tsrg_feed_snapshot_items',
    'post_moderation_state'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', table_name);
  END LOOP;
END
$server_owned$;

COMMIT;
