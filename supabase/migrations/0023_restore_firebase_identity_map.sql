-- Restore the Firebase-subject -> Supabase Auth UUID lookup after the
-- temporary Supabase-Auth-only experiment recorded in 0022.
--
-- Provenance: the connected staging project's read-only catalog on
-- 2026-12-04 confirms this table exists, has RLS enabled, and grants
-- service_role SELECT only. The original migration artifact was not present
-- in the repository. This file reconstructs the verified table shape and
-- grants; it is NOT evidence that production has the same schema or history.
--
-- Identity provisioning remains intentionally absent. The API cannot create
-- or change mappings. Never infer a mapping from email, client input, or a
-- Firebase UID's shape. A separate, trusted provisioning mechanism and
-- security review are required before protected features can be enabled.

CREATE TABLE IF NOT EXISTS public.user_identity_map (
  firebase_subject text NOT NULL,
  supabase_uid uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_identity_map_firebase_subject_check
    CHECK (
      length(firebase_subject) BETWEEN 1 AND 128
      AND firebase_subject ~ '^[A-Za-z0-9_-]+$'
    ),
  CONSTRAINT user_identity_map_pkey PRIMARY KEY (firebase_subject),
  CONSTRAINT user_identity_map_supabase_uid_key UNIQUE (supabase_uid),
  CONSTRAINT user_identity_map_supabase_uid_fkey
    FOREIGN KEY (supabase_uid) REFERENCES auth.users(id) ON DELETE CASCADE
);

ALTER TABLE public.user_identity_map ENABLE ROW LEVEL SECURITY;

-- No browser role may inspect or mutate mappings. The API only resolves
-- the mapping using its server-held service role; this grants read-only access.
REVOKE ALL ON TABLE public.user_identity_map FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.user_identity_map TO service_role;
