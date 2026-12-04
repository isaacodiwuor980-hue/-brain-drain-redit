-- Restore the Firebase-to-Supabase identity map after the staging-only 0022
-- removal. This migration creates an EMPTY table and never links accounts.
-- Existing-account provisioning still requires independently verified
-- ownership proof; do not populate this table from email or UUID shape.

CREATE TABLE public.user_identity_map (
  firebase_subject text PRIMARY KEY
    CHECK (length(firebase_subject) BETWEEN 1 AND 128
      AND firebase_subject ~ '^[A-Za-z0-9_-]+$'),
  supabase_uid uuid NOT NULL UNIQUE
    REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_identity_map ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_identity_map FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.user_identity_map TO service_role;

-- Fail the migration if inherited grants would expose the map to browser roles
-- or permit the API service role to invent/change mappings directly.
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.user_identity_map', 'SELECT')
    OR has_table_privilege('anon', 'public.user_identity_map', 'INSERT')
    OR has_table_privilege('authenticated', 'public.user_identity_map', 'SELECT')
    OR has_table_privilege('authenticated', 'public.user_identity_map', 'INSERT')
    OR has_table_privilege('service_role', 'public.user_identity_map', 'INSERT')
    OR has_table_privilege('service_role', 'public.user_identity_map', 'UPDATE')
    OR has_table_privilege('service_role', 'public.user_identity_map', 'DELETE')
    OR has_table_privilege('service_role', 'public.user_identity_map', 'TRUNCATE')
    OR NOT has_table_privilege('service_role', 'public.user_identity_map', 'SELECT')
  THEN
    RAISE EXCEPTION 'Unexpected inherited identity-map privileges; migration stopped';
  END IF;
END;
$$;
