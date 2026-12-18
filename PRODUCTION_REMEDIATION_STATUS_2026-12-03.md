# Brain Drain — Production Remediation Status

**Date:** 3 December 2026  
**Working branch:** `codex/production-readiness-2026-12-02`  
**Review target:** repository default branch `arena/7af7488e-brain-drain-redit`  
**Pull request:** #8 — keep open for review  
**Decision:** **Not yet production-ready. Do not merge as a production release.**

This document records source changes made after the full audit. A source patch is not considered closed evidence until current CI, isolated integration tests and relevant service-level verification pass.

## Remediation completed in source

### Local account isolation and data preservation

- Added explicit local owner metadata to Brains, Brain nodes, posts/drafts, comments, conversations, messages, notifications, Circles, check-ins, missions, milestones, reputation, XP events and settings.
- Scoped local React Query keys and data reads by the active Firebase user/guest identity for the covered features.
- Changed legacy data handling to preserve ownerless records in IndexedDB while withholding them from the active account. No automatic ownership assignment or destructive migration is performed.
- Scoped Stories by author, local Habits by author, and mission reminders by account.
- Restricted local Circles, membership requests, check-ins and local conversations to the account that created them.
- Made Circle role/charter/member-approval actions fail closed pending a real server authorization model.
- Prevented local message, comment or notification persistence from being falsely reported as cross-user delivery.
- Removed fake automated Brain-push conversations and added UI language explaining local-only Messages, Notifications, Comments, Circles and Missions.
- Removed unscoped local Posts/Brains prefetch from app startup; only the public topic catalogue remains prefetched.
- Limited demo seeds for messages, notifications, Circles, missions and Brains to development mode. Sample IDs are random and sample Circle member counts are zero.
- Changed account data export to require the active owner and include only supported records with an explicit owner match. It excludes unowned legacy records, cloud data and unsupported stores; it is explicitly not a complete backup.
- Replaced global “clear all browser data” behavior with an owner-scoped IndexedDB deletion transaction. It preserves other accounts, ownerless legacy records, sign-in state, shared browser preferences and cloud data.
- Made reputation and XP history owner-scoped; new point and streak writes remain paused because there is no authoritative ledger.

### Brain ownership and transactions

- Added account ownership checks to local Brain save, detail load, export and delete operations.
- Made Brain and node writes transactional and owner-checked. New writes stamp the owner on each node.
- Preserved legacy nodes only under a parent Brain whose owner is verified; conflicting per-node ownership markers are excluded or rejected.
- Made Brain deletion remove its nodes atomically after verifying parent ownership.
- Kept cloud Brain details in the query cache only; they are not copied into the editable local store as unowned records.
- Rechecked local ownership after a network detail fetch so a late cloud response cannot overwrite a newer local edit.
- Changed Brain seed data to development-only.

### API, security headers and readiness

- Kept follow, global topic creation, privileged Circle operations, Brain cloud saves, publishing and reactions fail-closed where actual schema, identity or authorization is not verified.
- Tightened Firestore profile reads to owner-only and validate immutable profile document identity.
- Replaced wildcard/preview iframe framing with an explicit exact-origin `CSP_FRAME_ANCESTORS` allowlist; wildcard origins, non-local HTTP and paths are rejected. Default is same-origin only.
- Removed the invalid permissive `X-Frame-Options: ALLOWALL` header.
- Emit HSTS only on HTTPS requests as interpreted through configured trusted proxy settings.
- Made production readiness fail when Firebase project configuration, Supabase connectivity or the identity-map table is unavailable. Development local-only mode can still skip cloud dependencies.
- Kept liveness independent from cloud services.
- Updated the deploy-hook curl invocation to fail on HTTP error responses and retry bounded transient failures.

### Regression coverage added or updated

The branch contains new/updated tests for:
- Local comment isolation and ownership.
- Mission deletion transactions and account ownership.
- Brain save, read, export, delete and node transaction ownership.
- Cloud/local Brain detail races.
- Settings export filtering and account-scoped clearing.
- Habit ownership and privacy.
- Discovery/follow and topic-creation gates.
- Production readiness dependency checks.
- CSP exact-origin validation.
- Reputation and vote-reward containment.
- Composer Brain ownership.

These are source-level test additions. They do not replace a verified run on the latest branch head.

## Critical blockers still open

### P0 — Identity and database compatibility

1. **Firebase-to-Supabase identity provisioning is not complete.** The identity map lookup and route-level requirements exist, but no fully reviewed new-user provisioning, duplicate handling, account recovery, deletion or active-user migration has been verified. Never link existing accounts by email or UUID-shaped Firebase subjects.
2. **The live Supabase schema and repository migrations are not reconciled.** Historical metadata records disagree about the follow tables, identity-map objects, functions, columns and migration history. Do not apply repository migrations blindly.
3. **The API uses a service-role Supabase client.** Service role bypasses RLS. Complete route-by-route authorization and effective grant/RLS/function/trigger testing remains open.
4. **Live account-isolation and data-retention verification is not complete.** Client-side ownership markers protect the covered IndexedDB flows; they are not an authorization boundary against modified clients, direct database writes, older app versions or other services.
5. **Backup and restore are not proven.** The existing backup script is not approved as a production procedure. A verified restore drill to an isolated target and an inventory of Supabase Storage, Firebase Auth/Firestore, secrets and deployment configuration remain required.

### P1 — Product functions that are intentionally unavailable or local-only

- Post/comment reactions and vote-state APIs remain paused.
- Following/follow-graph writes remain paused.
- Cloud Brain save and multi-device Brain synchronization remain paused.
- Comments are local-only; there is no mounted shared comments service.
- Circle discovery, membership, requests, roles, moderation and library are not yet server-authoritative.
- Messages and notifications remain local-only; no cross-user delivery service is mounted.
- Stories and media remain local-only; no server media lifecycle/retention flow is proven.
- Missions and habits are local-only; points, streaks and leaderboards are not authoritative services.
- Post creation currently supports only the explicit public API audience; unsupported audience/complex payloads are held for review.
- Skill/Brain publication and share flows remain limited or paused.
- TSRG remains a prototype/simulation and is not a validated live ranking or expertise system.
- Analytics/client-error ingestion remains paused pending a privacy, retention and deletion design.

These features must either be completed with server-enforced authorization and integration tests, or be explicitly excluded from the first release with honest UI states. A disabled UI control is not a completed feature.

### P2 — Release engineering and verification

- Current high/critical npm audit findings were reported by an earlier CI run. A new dependency audit must pass or every finding must have a documented, approved exception; do not lower the CI threshold.
- Playwright browser tests are not yet evidenced as part of CI; the E2E runner dependency and browser setup require verification.
- Real Firebase emulator rules/auth tests, Supabase RLS/grant tests, multi-user browser flows, mobile device tests, restore drills and load tests remain unverified.
- Distributed rate limiting and multi-instance behavior require a real Redis/production topology test.
- Production CSP origins, trusted proxy hops, secrets and deployment settings must be verified for the actual host.
- CI deployment must verify the deployed service health/readiness after the hook succeeds and must require a clear environment approval and rollback plan.

## Merge requirements

- Keep PR #8 open against the current repository default branch; do not merge to `main` as a substitute.
- Re-fetch branch heads immediately before merging. The default branch and `main` have historically diverged.
- Resolve the documented overlapping files with a three-way behavior review; preserve data, types, auth gates, tests and default-branch changes.
- Require a fresh successful CI result on the exact final PR head SHA.
- Require isolated Firebase/Supabase integration evidence and a verified backup/restore rehearsal.
- Do not deploy or run live migrations until each exact change has a safe plan, backup/recovery evidence and separate explicit approval.

## Evidence boundary

No production rows, personal user content, passwords or API keys were read or changed by these source edits. No live schema migration, account provisioning, data deletion, backup, restore or deployment was performed. The repository source was modified only on the working branch.

**Current gate: NO-GO for production.** The branch has meaningful safety improvements, but the identity lifecycle, actual database authorization, recoverability and several collaborative product services remain unverified or unavailable. This status must not be represented as “everything working” or as a production-readiness certification.

## Additional hardening after the initial status write

- Removed global app-start prefetches of local posts and Brains, which were not keyed by account. Public topics remain prefetched.
- Hidden the prototype-only live-session banner outside development.
- Added explicit per-node local ownership markers. Brain save stamps node ownership, snapshots include only nodes beneath a verified owned Brain, detail loads exclude conflicting-owner nodes, and Brain deletion preserves nodes with another explicit owner.
- Made the production CSP frame-ancestor configuration reject wildcard origins, non-local HTTP origins, credentials and paths. The default is `'self'`; exact HTTPS preview origins must be explicitly configured. The environment example uses a dotenv-safe quoted value.
- Applied CSP frame ancestors to both the main server and standalone API responses; removed the invalid permissive `X-Frame-Options` value. HSTS is set only for HTTPS requests.
- Production readiness now requires Firebase project configuration, Supabase connectivity and a reachable identity-map table. It remains a dependency probe, not proof of populated mappings, route authorization, RLS, backup or full product health.
- Added regression coverage for CSP validation and production readiness, and extended Brain tests for node ownership and account-scoped deletion.
- Deployment-hook curl calls now fail on HTTP error responses and use bounded retries.

These source changes still require a passing CI run on the latest PR head and real isolated-service verification. They do not close the external P0 gates above.
