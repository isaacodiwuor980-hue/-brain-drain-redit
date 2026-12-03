-- LOCAL REVIEW ONLY. Do not apply until the actual skills schema, grants,
-- role memberships, policies, API write path and migration history are
-- reconciled and the exact staging operation is separately authorized.
--
-- Migration 0002 creates public.skills with private/in_review/published
-- states but does not enable RLS. The API server uses service_role and applies
-- status/ownership checks before returning results. Browser roles must not
-- bypass those checks by querying the table directly.
--
-- This proposal makes the table server-only. It intentionally does not add
-- client policies or invent author_id values. The repository's API expects
-- author_id and updated_at, which are absent from the local 0002 definition;
-- resolve that schema mismatch separately before enabling skill writes.
DO $$
BEGIN
  IF to_regclass('public.skills') IS NULL THEN
    RAISE EXCEPTION 'skills table missing; proposal stopped';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = 'public.skills'::regclass
       AND attname = 'status' AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'skills.status missing; proposal stopped';
  END IF;
END $$;

ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.skills FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.skills TO service_role;
