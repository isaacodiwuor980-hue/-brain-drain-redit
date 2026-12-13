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

-- All three tables are server-owned. RLS is defense in depth; the API must
-- still re-check current authorization for every snapshot page because this
-- service's existing Supabase client uses the service role and bypasses RLS.
DO $server_owned$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'user_blocks',
    'tsrg_feed_snapshots',
    'tsrg_feed_snapshot_items'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', table_name);
  END LOOP;
END
$server_owned$;

COMMIT;
