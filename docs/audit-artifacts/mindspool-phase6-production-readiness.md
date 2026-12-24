# MindSpool Phase 6 — production readiness checkpoint

**Date:** 2026-12-17 (UTC)
**Branch:** `arena/10f21561-brain-drain-redit`
**Status:** **LOCAL MERGED-TREE VALIDATION PASSED; PRODUCTION SIGN-OFF BLOCKED.**

## Scope

Phase 6 M1 owner-scoped local-data hardening and the approved M2 core-flow fixes are implemented in source with regression coverage. No database migration, cloud-service change, paid-service change, or deployment was performed. This report distinguishes local automated evidence from runtime and live-service acceptance.

## Implemented hardening

- Added strict local-record validation and owner/visibility policies for Brains, nodes, posts, Skills, and realtime sessions.
- Routed local Brain loading through owner-checked strict reads; foreign or malformed related rows fail closed instead of producing a partial editable Brain.
- Scoped Library tabs, deep links, command-palette destinations, and Discover Rail navigation to the active owner's editable records.
- Added owner-checked transactional local branch mutations, including default-branch setup and tag updates.
- Added fail-closed cloud list/detail validation for public visibility, canonical owner matching, malformed rows, cross-Brain nodes, and duplicate identities.
- Added signed-out/explicit-public `brainId` deep-link handling to the server-verified public detail view; private, malformed, cross-Brain, and degraded-provenance responses remain rejected.
- Added Dashboard-level guest sample handoff coverage for both the onboarding storage signal and the URL fallback; App-level initial mounting and real-browser behavior remain separate acceptance gates.
- Made onboarding Back a read-only review of earlier steps, preserved forward-only server transitions, and added explicit completion/home behavior for an already-completed state.
- Hardened NodeEditor rendering and mutations so foreign rows remain in state but are not rendered, edited, linked, deleted, or used as root/branch targets.
- Scoped realtime session reads and mutations, Skill provenance, saved posts, search records, analytics, and social cache writes to the active account.
- Made notification deep links fail closed for foreign, malformed, missing, or unreadable cached posts.
- Limited Story expiry cleanup to the active owner; foreign and signed-out records are not deleted by another account's cleanup.
- Blocked import collisions with foreign, unowned, malformed, or cloud-metadata Brain records.
- Replaced the shared guest-profile cache key with owner-specific keys and owner/shape validation; legacy shared-key rows are not migrated or trusted.
- Added strict personality-settings reads/writes and malformed-record rejection.
- Preserved route-error navigation and bug-report recovery with strict storage operations.
- Kept gated shared features and disabled legacy maintenance disabled.

## Merged-tree rehearsal for PR #155

The overlap with `origin/main` (`946bbb178f1ae4e6aef73c6fd85dbc7e87ba5140`) was resolved without resetting or rebasing either line. The final merged working tree was rehearsed again after restoring the owner-checked transactional Brain-connection writes and unified local-record ownership policy.

| Check | Result | Log |
| --- | --- | --- |
| Full merged-tree Vitest suite | **PASS — 490 files, 2,524 tests** | `/tmp/mindspool-merge-full-final.log` |
| Merged-tree ESLint and TypeScript | **PASS — zero errors; five existing React effect warnings** | `/tmp/mindspool-merge-lint-final.log` |
| Merged-tree production build | **PASS** | `/tmp/mindspool-merge-build-final.log` |
| Focused connection/ownership regressions | **PASS — 5 files, 35 tests** | `/tmp/mindspool-merge-connections-focused-1.log` |

These are local merged-tree results, not a GitHub CI result for the eventual merge commit and not production approval. The earlier **434 files / 2,253 tests** rehearsal remains historical pre-merge evidence. Browser E2E, live two-account validation, shared-service configuration, and the remaining release gates below are still open.

## Verified local checks

| Check | Result | Log |
| --- | --- | --- |
| Full Vitest suite | **PASS — 434 files, 2,253 tests** | `/tmp/mindspool-final-rehearsal-full.log` |
| Focused cloud-provenance/deep-link regressions | **PASS — 5 files, 32 tests** | `/tmp/mindspool-m2-deep-link-focused-2.log` |
| ESLint and TypeScript | **PASS — zero errors and zero warnings** | `/tmp/mindspool-final-rehearsal-lint.log` |
| Production build | **PASS** | `/tmp/mindspool-final-rehearsal-build.log` |
| Built-server HTTP smoke | **PASS for HTML routes; API fail-closed as expected** | `/tmp/mindspool-final-rehearsal-smoke.log` |
| Diff whitespace check | **PASS** | `git diff --check` |

The full suite includes the M2 regressions for owner-scoped Library behavior, signed-out/public `brainId` opening and private-detail rejection, Dashboard-level guest sample handoff, onboarding Back/review/completion, cloud visibility and malformed/degraded-provenance detail responses, and transactional local branch operations.

## Built-server smoke result

The final production bundle was started locally on port 3100 and then stopped gracefully (`final-rehearsal-production-serve-59ee1f58`). Response evidence is recorded in `/tmp/mindspool-final-rehearsal-smoke.log`.

- `GET /`, `/library`, `/library?brainId=public`, `/library?sample=1`, `/missions`, and `/settings` returned **200** HTML responses.
- `/` included the expected CSP, `X-Frame-Options`, and HSTS headers.
- `GET /api/ready` returned **503** with `server=ok`, `auth=fail`, `supabase=fail`, and `redis=fail`.
- An unknown `/api/*` route returned **503** because the production rate-limiting service was unavailable.

These HTML responses verify server routing, not rendered browser behavior. The API result is **not** a healthy production dependency result; it confirms fail-closed behavior when the shared services are absent from this local process.

## Browser and live-service rehearsal

- **Browser E2E: BLOCKED, not passed.** The Chromium run completed one request-only security-header test, but three page tests could not launch because the Playwright Chromium executable was absent. The standard `npx playwright install chromium` attempt failed with network `ECONNRESET`. Logs: `/tmp/mindspool-final-rehearsal-e2e.log` and `/tmp/mindspool-final-rehearsal-install-chromium.log`.
- **Supabase connector: credentials valid; service health checked read-only.** Both listed projects reported Auth, database, REST, and storage as healthy. Their Realtime health payloads still reported `db_connected=false` and `replication_connected=false`; this is not evidence of working realtime connectivity. No SQL writes, account creation, migrations, or cloud configuration changes were made.

## Remaining release gates

1. Configure and verify the application's production Auth, Supabase, and shared Redis/rate-limit dependencies; connector health alone does not configure this app. Then recheck `/api/ready` and unknown API routes.
2. Resolve the missing-browser/network blocker and execute real-browser E2E, including App-level initial mounting of the guest sample handoff, public and owner `brainId` deep links, onboarding Back/done/home flows, route recovery, and blocked-storage behavior.
3. With explicit approval for a test environment and any required test-account creation, run two-account live tests for owner isolation, private/public visibility, account switching, reactions, comments, Stories, and realtime sessions.
4. Verify production security headers, migrations/backup/restore, deployment configuration, accessibility, and device/network performance.
5. Complete live acceptance of the M2 Library, public/owner deep links, cloud sync, onboarding, and branch flows; local regression tests do not prove live service behavior.

**Release conclusion:** the local release candidate passes automated code/build gates and the built-server HTTP rehearsal, but browser E2E, live two-account validation, Redis/realtime verification, performance, and deployment configuration remain open. It is not ready for production deployment or production security sign-off.
