# Supabase Auth-only migration

**Branch:** `work/supabase-auth-only-2026-12-07`

## Active architecture

- Supabase Auth is the sole application authentication provider.
- Browser sign-in uses Supabase Auth HTTP endpoints with PKCE for Google OAuth, email confirmation and password recovery.
- The browser stores the Supabase access/refresh session; the API verifies access tokens against Supabase Auth's user endpoint.
- The API uses the returned Supabase UUID directly as the canonical application user ID.
- There is no active Firebase-to-Supabase identity-map lookup or Firebase shadow-account provisioning.
- Recent-auth checks use the verified Supabase JWT AMR timestamp.
- Profile-media upload uses the current Supabase session. Phone and Gmail contact matching are paused: the old per-user-salt hashing model cannot match different users, and the discovery API endpoints are not mounted. Do not request contact permissions until a reviewed privacy-preserving matching protocol and server endpoint are implemented.

## Environment

Browser build variables for the single Netlify site:
- VITE_SUPABASE_URL
- VITE_SUPABASE_PUBLISHABLE_KEY
- VITE_LOCAL_ONLY=false
- BASE_PATH=/
- VITE_API_BASE_URL left empty or unset: the browser calls the same-origin Netlify Function at /api.

Function runtime variables (Functions scope, never VITE variables):
- SUPABASE_URL
- SUPABASE_PUBLISHABLE_KEY
- SUPABASE_SERVICE_ROLE_KEY (server-only)
- REDIS_URL (required for production distributed rate limits)
- CORS_ORIGIN only when an explicitly approved cross-origin caller is needed.

The Netlify Function reads an explicit allowlist of runtime values before importing the existing Express API. Keep service-role, Redis and other server secrets out of browser build variables, source code, Git history and client artifacts. The current Netlify site has no configured site/team variables and has not been verified through a deploy preview; see NETLIFY_DEPLOYMENT.md.

## Supabase Auth setup

Configure Email and Google providers in each Supabase project. Set the exact Site URL and redirect allow-list entries for local, staging and production. Configure signup-confirmation and password-recovery templates and verify the Supabase OAuth callback URL shown by the Google provider setup. Phone/Gmail contact matching remains paused; no separate Google Contacts OAuth client is required.

## Historical database objects

Legacy `user_identity_map` schema, Firebase-specific migration SQL and provisioning RPC history are retained for audit. They are not part of the active request path. Do not drop legacy tables, rows or functions in production until the production catalog, migration ledger, row counts, grants, foreign keys and backup/restore state have been independently verified. Any retirement should use a reviewed forward migration.

## Story media deletion follow-up — migration 0065 (source only; not applied)

The branch adds `supabase/migrations/0065_queue_unpublished_story_media_deletes.sql`. It introduces `queue_unpublished_story_media_delete_v1(uuid,text[])`, a service-role-only RPC that serializes deletion against Story publication by locking the upload-registry row. It rejects media already referenced by a published Story and queues cleanup only for a registered, unpublished upload. Storage deletion remains the durable outbox worker's responsibility.

**Validation performed:** the new RPC is covered by a synthetic PGlite migration test, and the API route has mocked HTTP tests. These are not a live Supabase migration rehearsal or a real Storage test. The staging ledger was previously read through migration 0064; 0065 has not been applied to staging or production. No database write was performed for this change.

**Apply gate:** first confirm staging still has the expected 0052/0053 tables and function signatures, inspect the current migration ledger and grants, take and verify a restorable backup, then apply 0065 to staging and test (1) attachment conflict, (2) unpublished cleanup queueing, (3) actual Storage object deletion, and (4) retry after a Storage outage. Only after that evidence and an explicit approval should it be considered for production. Keep `shared_stories_v1` and the deployment gate off until the scheduler, high-entropy environment secret and cleanup route are configured and tested.

## Release gates still open

- Exact-head CI must pass.
- Two real staging Supabase Auth accounts must complete signup, email confirmation, Google OAuth, login, logout, refresh, recovery, account switching and cross-account API isolation.
- Browser PKCE/OAuth/password-recovery session lifecycle needs real staging verification.
- Phone/Gmail friend matching is deliberately disabled until the privacy model and API implementation are replaced.
- Production schema, migration ledger, grants, RLS and compatibility remain unverified.
- No production backup or isolated restore drill has been performed.
- Netlify site, API host, real API origin, custom domain and deployment history remain unverified.
- Shared posts/comments/votes, Stories, messaging, Circles, habits, Following and live TSRG remain feature-gated. Do not enable them as part of the authentication migration.
- No production migration, account deletion, data deletion, merge or deployment was performed by this code change.
