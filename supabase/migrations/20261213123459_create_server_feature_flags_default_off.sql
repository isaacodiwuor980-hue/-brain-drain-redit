-- Add the server-side kill-switch registry to older primary installations.
--
-- All seeded flags default to false. Source-owned release gates remain the
-- final non-overridable interlock. The API server uses service_role for reads;
-- browser roles cannot read or mutate this table. Existing flag values are
-- preserved on conflict so this migration never silently enables/disables a
-- previously configured flag.

BEGIN;

CREATE TABLE IF NOT EXISTS public.server_feature_flags (
  name text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.server_feature_flags ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.server_feature_flags
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.server_feature_flags TO service_role;

INSERT INTO public.server_feature_flags (name, enabled) VALUES
  ('experimental_tsrg_feed', false),
  ('following_feed_v1', false),
  ('mentorship_v1', false),
  ('shared_comments_v1', false),
  ('shared_communities_v1', false),
  ('shared_habits_v1', false),
  ('shared_messaging_v1', false),
  ('shared_posts_v1', false),
  ('shared_stories_v1', false),
  ('tsrg_live_v1', false),
  ('tsrg_phase1_data_collection', false),
  ('tsrg_phase2_authority_gating', false),
  ('tsrg_phase3_bridging_labels', false),
  ('tsrg_phase4_adversarial', false),
  ('tsrg_phase5_pagerank', false),
  ('tsrg_phase6_dopamine', false),
  ('tsrg_phase7_goldmine', false),
  ('tsrg_phase8_corpus', false),
  ('weighted_votes_v2', false),
  ('feed_interest_tracking_v2', false),
  ('binary_comment_votes_v1', false),
  ('brain_collaboration_v1', false),
  ('post_visibility_v1', false),
  ('tsrg_snapshot_v1', false),
  ('moderation_v1', false),
  ('block_enforcement_v1', false)
ON CONFLICT (name) DO NOTHING;

COMMIT;
