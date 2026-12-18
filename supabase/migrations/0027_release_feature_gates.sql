-- Seed server-enforced gates for the new release integrations. All remain
-- disabled until the matching deployment configuration, identity mapping,
-- client integration, and recovery tests have passed.
INSERT INTO public.server_feature_flags(name, enabled) VALUES
  ('weighted_votes_v2', false),
  ('shared_comments_v1', false),
  ('tsrg_live_v1', false)
ON CONFLICT (name) DO NOTHING;
