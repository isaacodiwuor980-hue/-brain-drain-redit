-- Reassert the API-only public-schema boundary on projects whose live
-- migration history predates the common browser-access revocation.
--
-- The browser uses Supabase Auth and the same-origin application API. The
-- API server is the only application component that accesses public-schema
-- data through its server-only Supabase service-role client. This migration
-- deliberately preserves every existing service_role table/sequence grant;
-- it only removes PUBLIC/anon/authenticated access and hardens future
-- postgres-owned tables/sequences. Storage and Supabase Auth schemas are not
-- changed.
--
-- This is forward-only and safe to run on both the primary schema and staging:
-- REVOKE operations are idempotent and do not mutate application rows.

BEGIN;

REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;

GRANT USAGE ON SCHEMA public TO service_role;

COMMIT;
