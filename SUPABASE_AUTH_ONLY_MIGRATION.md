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

Browser build variables:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_API_BASE_URL` for the separate Express API origin (required for a Netlify static deployment)
- `VITE_LOCAL_ONLY=false`
- Optional `VITE_GOOGLE_OAUTH_CLIENT_ID` for Contacts discovery only

API host variables:
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server-only)
- `REDIS_URL`
- `CORS_ORIGIN`
- `NODE_ENV=production`

Never expose the service-role key, DB URL, Redis credentials or scheduler secrets through any VITE variable.

## Supabase Auth setup

Configure Email and Google providers in each Supabase project. Set the exact Site URL and redirect allow-list entries for local, staging and production. Configure signup-confirmation and password-recovery templates and verify the Supabase OAuth callback URL shown by the Google provider setup. Verify the separate Google Contacts OAuth client and People API only when that feature is needed.

## Historical database objects

Legacy `user_identity_map` schema, Firebase-specific migration SQL and provisioning RPC history are retained for audit. They are not part of the active request path. Do not drop legacy tables, rows or functions in production until the production catalog, migration ledger, row counts, grants, foreign keys and backup/restore state have been independently verified. Any retirement should use a reviewed forward migration.

## Release gates still open

- Exact-head CI must pass.
- Two real staging Supabase Auth accounts must complete signup, email confirmation, Google OAuth, login, logout, refresh, recovery, account switching and cross-account API isolation.
- Browser PKCE/OAuth/password-recovery session lifecycle needs real staging verification.\n- Phone/Gmail friend matching is deliberately disabled until the privacy model and API implementation are replaced.
- Production schema, migration ledger, grants, RLS and compatibility remain unverified.
- No production backup or isolated restore drill has been performed.
- Netlify site, API host, real API origin, custom domain and deployment history remain unverified.
- Shared posts/comments/votes, Stories, messaging, Circles, habits, Following and live TSRG remain feature-gated. Do not enable them as part of the authentication migration.
- No production migration, account deletion, data deletion, merge or deployment was performed by this code change.
