-- PROPOSAL ONLY — do not apply.
--
-- Topics → Circles in storage, phase 1 (additive and reversible).
--
-- Navigation, search, the composer and post attribution already use Circles. What
-- is still topic-shaped is storage: public.posts.topic_id is NOT NULL and remains
-- the only attribution column. This phase adds Circle attribution next to it and
-- records every topic it could not map, so nothing is silently dropped.
--
-- Deliberately NOT in this file: dropping public.posts.topic_id or the topics
-- table. That is phase 2 and must wait until
--   * `SELECT count(*) FROM public.posts WHERE community_id IS NULL` is understood,
--   * no client reads topic_id (grep + a release of telemetry),
--   * restore_topic_storage_v1() has been rehearsed on a restored copy.
--
-- Acceptance tests: api-server/src/routes/topics-to-circles.migration.test.ts

BEGIN;

-- ── Mapping table (reviewed data, not inferred at runtime) ───────────────────
CREATE TABLE IF NOT EXISTS public.topic_circle_map_v1 (
  topic_id text PRIMARY KEY,
  circle_id text NOT NULL,
  mapped_by uuid,            -- reviewer, nullable: authored by a migration owner
  mapped_at timestamptz NOT NULL DEFAULT now()
);

-- ── Unmapped work list ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.topic_circle_unmapped_v1 (
  topic_id text PRIMARY KEY,
  post_count integer NOT NULL,
  last_seen timestamptz NOT NULL DEFAULT now()
);

-- ── Circle attribution on posts ─────────────────────────────────────────────
ALTER TABLE public.posts
  ADD COLUMN IF NOT EXISTS community_id text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'posts_community_id_fkey' AND conrelid = 'public.posts'::regclass
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT posts_community_id_fkey
      FOREIGN KEY (community_id) REFERENCES public.communities(id) ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS posts_community_created_v1
  ON public.posts (community_id, created_at DESC);

-- ── Backfill (idempotent: only rows that are still unattributed) ────────────
UPDATE public.posts AS post
SET community_id = map.circle_id
FROM public.topic_circle_map_v1 AS map
WHERE map.topic_id = post.topic_id
  AND post.community_id IS NULL
  AND EXISTS (SELECT 1 FROM public.communities AS circle WHERE circle.id = map.circle_id);

-- ── Report what still needs a human decision ────────────────────────────────
TRUNCATE public.topic_circle_unmapped_v1;

INSERT INTO public.topic_circle_unmapped_v1(topic_id, post_count)
SELECT post.topic_id, count(*)::integer
FROM public.posts AS post
WHERE post.community_id IS NULL
GROUP BY post.topic_id;

ALTER TABLE public.topic_circle_map_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.topic_circle_unmapped_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.topic_circle_map_v1, public.topic_circle_unmapped_v1
  FROM PUBLIC, anon, authenticated, service_role;

-- ── Rollback for phase 1 ────────────────────────────────────────────────────
-- Safe because phase 1 removed nothing: topic_id and the topics table are
-- untouched, and community_id is new. Phase 2 must not reuse this.
CREATE OR REPLACE FUNCTION public.restore_topic_storage_v1()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $restore$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'posts' AND column_name = 'topic_id'
  ) = false THEN
    RAISE EXCEPTION 'refusing to roll back phase 1: posts.topic_id is already gone'
      USING ERRCODE = '55000';
  END IF;

  DROP INDEX IF EXISTS public.posts_community_created_v1;
  ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_community_id_fkey;
  ALTER TABLE public.posts DROP COLUMN IF EXISTS community_id;
  DROP TABLE IF EXISTS public.topic_circle_unmapped_v1;
  DROP TABLE IF EXISTS public.topic_circle_map_v1;
END;
$restore$;

REVOKE ALL ON FUNCTION public.restore_topic_storage_v1() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
