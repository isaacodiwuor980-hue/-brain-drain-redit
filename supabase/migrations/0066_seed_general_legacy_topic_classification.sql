-- Keep the legacy posts.topic_id foreign key valid while user-facing
-- interest discovery and targeting move to Circles.
--
-- New posts without an explicit legacy classification use this stable
-- catch-all row. Existing topic IDs, labels and post relationships are kept.
-- This is additive and safe to re-run on partially migrated projects.

INSERT INTO public.topics (id, name, description, category, "order")
VALUES (
  'general',
  'General',
  'Catch-all legacy classification for posts that are not assigned a legacy topic. User-facing interest discovery lives in Circles.',
  'General',
  0
)
ON CONFLICT (id) DO NOTHING;
