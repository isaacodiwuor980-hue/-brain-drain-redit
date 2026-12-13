-- Revoke accidental browser-role grants from server-managed tables.
-- These tables intentionally have no client RLS policies and are accessed by
-- validated API/server jobs using the Supabase service role only.
-- Applied to BRAIN-DRAIN-STAGING as migration version 20261204144611.

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'analytics_events',
    'brain_scores',
    'mission_scores',
    'post_scores',
    'user_topic_affinity'
  ]
  LOOP
    IF to_regclass(format('public.%I', table_name)) IS NULL THEN
      RAISE EXCEPTION 'Required server-managed table public.% is missing', table_name;
    END IF;
    EXECUTE format(
      'REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      table_name
    );
  END LOOP;
END
$$;
