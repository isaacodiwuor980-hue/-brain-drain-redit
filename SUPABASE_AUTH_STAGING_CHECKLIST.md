# Supabase Auth-only staging acceptance checklist

**Purpose:** verify the active authentication architecture and gated application APIs without relying on Firebase identity mapping or touching production.

**Stop condition:** use only an already designated, explicitly authorized isolated staging project. Do not create/switch projects, use production data, request credentials in chat, or execute database writes/migrations until the target, exact operation, backup and rollback have been reviewed and approved.

## 1. Confirm the environment

- [ ] Confirm the project is the intended isolated staging project; record its non-secret project name/region privately.
- [ ] Confirm staging frontend origin, API origin, Supabase URL and configured Google OAuth callback/redirect allow-list.
- [ ] Confirm VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY and VITE_API_BASE_URL are correct for the browser build.
- [ ] Confirm API-only SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, server-only SUPABASE_SERVICE_ROLE_KEY, REDIS_URL, CORS_ORIGIN and NODE_ENV=production are configured in the secret manager.
- [ ] Confirm no service-role key, DB URL, Redis credential or scheduler secret appears in client variables, build artifacts, logs or responses.
- [ ] Confirm shared-feature flags and the live TSRG source interlock remain off for the initial auth-only tests.

## 2. Prepare test identities

- [ ] Create two disposable Supabase Auth users, A and B, in the isolated staging project using the approved test method.
- [ ] Keep their credentials outside chat, logs, source control and test artifacts.
- [ ] Do not create Firebase identities, shadow users or rows in user_identity_map; that is not the active architecture.
- [ ] Keep any existing experimental accounts untouched.

## 3. Verify the Supabase Auth lifecycle

For both A and B, test and record sanitized outcomes for:

- [ ] Signup and email confirmation.
- [ ] Email/password login and invalid/expired password behavior.
- [ ] Google OAuth through the real browser PKCE redirect/callback flow, including allowed and rejected redirect origins.
- [ ] Session restoration after page reload and access-token refresh.
- [ ] Logout and subsequent rejection of the old session.
- [ ] Password recovery request, callback, password change and fresh login.
- [ ] Account switch in the same tab and across multiple tabs; old account caches and in-flight requests must not be shown as the new account.
- [ ] Expired, malformed, wrong-project, anon-role and service-role tokens must not be accepted as authenticated user sessions.
- [ ] Auth upstream outage and missing server configuration must fail closed without exposing upstream payloads or tokens.

## 4. Verify API authorization and recent authentication

- [ ] Verify /api/healthz liveness and /api/ready readiness against staging; readiness must include the configured cloud dependencies and shared Redis.
- [ ] Verify /api/me (or the current equivalent) returns only the authenticated user's own canonical Supabase UUID and is not publicly cacheable.
- [ ] For each enabled private API route, test A can access A's records and cannot read, create on behalf of, update or delete B's records.
- [ ] Repeat in reverse: B cannot access or mutate A's records.
- [ ] Test unauthenticated, malformed token, stale session, wrong-owner and unavailable database responses.
- [ ] For sensitive writes protected by requireRecentAuthentication, verify recent authentication succeeds and a session older than the configured five-minute window is rejected; verify the timestamp comes from server-verified Supabase claims, not a caller header.
- [ ] Confirm browser/API responses never expose service-role keys, voter identities, private fields, raw upstream SQL errors or private content in caches.

## 5. Reconcile migrations and database security before enabling features

- [ ] Re-read the actual migration ledger and compare it with the repository files; do not assume repository numbering matches Supabase's applied migration names.
- [ ] Inspect only metadata first: tables/columns, indexes, constraints, RLS flags and policies, table/column grants, role membership, function signatures/owners/bodies/EXECUTE grants, triggers and Storage buckets/policies.
- [ ] Check the actual follow graph shape; do not assume follows and user_follows are interchangeable.
- [ ] Identify any already-applied SQL by actual ledger version and object definitions. Never edit/replay an applied migration.
- [ ] Verify database and Storage backup/recovery coverage. Database backup alone does not include Storage object bytes or all Auth/project settings.
- [ ] Treat 0065_queue_unpublished_story_media_deletes.sql as unapplied until the current ledger and object definitions prove otherwise. Review and test it in the approved isolated environment before requesting approval to apply it.
- [ ] For every proposed migration, record exact SQL, intended objects, lock/availability impact, preconditions, verification queries and recovery plan. Obtain separate explicit approval before applying it.

## 6. Test features only after their own approval

Keep all feature gates off while completing auth verification. When a vertical is separately approved, test it with both accounts:

- [ ] Shared posts: idempotent create/replay, conflicting ID rejection, deletion/visibility behavior and author isolation.
- [ ] Comments: nested replies, edit/delete/restore/pin, keyset pagination and cross-account isolation.
- [ ] Weighted reactions: own-state reads only, revision conflicts, operation replay, remove-then-select behavior, uncertain response reconciliation, recent-auth policy and zero public voter/count leakage.
- [ ] Stories: image/video/PDF validation, upload-size limits, signed URL expiry, partial upload cleanup, atomic publish, delete-versus-publish race and retry after Storage failure.
- [ ] Following: correct UUID-native graph, bounded pagination, ownership checks and graceful failure.
- [ ] Brain attachment/media post flows: keep unavailable until visibility checking and upload authorization are atomic and tested.
- [ ] TSRG: keep live serving disabled. Validate candidate visibility/moderation first, then trusted signal provenance, globally stable pagination, minority-evidence handling, fairness, adversarial/coordination tests, privacy and rollback in a separately reviewed process.
- [ ] Points, stakes, truth adjudication and automatic rewards/penalties: remain out of scope until there is a trusted ledger and approved outcome process.

## 7. Release evidence

- [ ] Attach exact commit SHA and exact Actions run links.
- [ ] Record browser/device and account-isolation results without credentials, emails, tokens, private content or complete account IDs.
- [ ] Record actual migration ledger and sanitized metadata diffs.
- [ ] Record tested backup recovery scope, including Storage and other external services.
- [ ] Record feature flags and source-level interlocks left disabled or enabled, with approval reference.
- [ ] Record deployment origin, health/readiness result, monitoring and rollback details.
- [ ] Mark a gate complete only when its real test evidence exists. Mocks, synthetic PGlite tests and green CI must be labeled as such.

**Expected result before staging sign-off:** both test accounts pass the Auth lifecycle and account isolation checks, the exact environment and schema are known, recovery is verified, and every feature left enabled has passed its own two-account tests. Otherwise report BLOCKED with the exact failing gate; do not infer success.
