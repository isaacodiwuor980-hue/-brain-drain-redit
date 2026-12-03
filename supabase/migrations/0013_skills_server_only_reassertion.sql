-- Reassert server-only skills access after the first security-hardening pass.
-- This is intentionally idempotent and safe on a clean canonical staging schema.
DO $$
DECLARE policy_name text;
BEGIN
  IF to_regclass('public.skills') IS NULL THEN
    RAISE EXCEPTION 'public.skills is required for this migration';
  END IF;
  FOR policy_name IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'skills'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.skills', policy_name);
  END LOOP;
END $$;
ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.skills FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.skills TO service_role;
