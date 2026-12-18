-- Seed shared messaging as disabled. The direct-message API is server-only:
-- clients authenticate with Firebase, while the API maps to Supabase UUIDs and
-- is the only writer for conversations, participants and messages.
INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_messaging_v1', false)
ON CONFLICT (name) DO NOTHING;
