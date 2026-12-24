# MindSpool full-system audit and completion plan

- **Audit date:** 2026-12-17
- **Repository:** isaacodiwuor980-hue/-brain-drain-redit
- **Target branch:** main
- **Audited commit:** 6528b310f93005c3bd27a6becd91e9c237156db5
- **Main CI:** run 50069258284, success on the audited commit
- **StudyArena review:** https://studyarena.com/a/f230b0af-2cab-4b19-a79c-8fd345dcac00

This is a source-and-connected-database audit. It does not authorize schema changes, data backfills, deployment, feature-gate activation, or DNS changes.

## 1. Release conclusion

MindSpool is not yet ready to enable shared posting, comments, weighted post voting, binary comment voting, TSRG ranking, shared Circles, or shared Stories. The codebase contains substantial implementation work, but critical server feature flags and source-owned release interlocks remain false. The primary Supabase project does not have the schema required by several of those routes.

The safe current behavior is to keep these features unavailable rather than let the service-role API read or write content without complete visibility, block, moderation, and ownership enforcement.

Supabase is the only application backend. This audit introduced no alternative data store and applied no migrations.

## 2. Immutable baseline

- Main HEAD: 6528b310f93005c3bd27a6becd91e9c237156db5.
- Post-merge CI run 50069258284: success on that exact SHA.
- No open pull requests were present during the audit.
- Primary project reemwkxwtchqsjjmtjuh and staging project gscuwaoyipuujkbvdefr both reported ACTIVE_HEALTHY on PostgreSQL 17.12.
- Primary has 52 public tables and 37 migration records, latest 20261215143459.
- Staging has 73 public tables and 83 migration records, latest 20261215135240.

## 3. Live database findings

### 3.1 Release flags

Both projects have exactly 27 rows in public.server_feature_flags and all 27 are false. This includes shared_posts_v1, shared_comments_v1, weighted_votes_v2, binary_comment_votes_v1, experimental_tsrg_feed, tsrg_live_v1, tsrg_snapshot_v1, post_visibility_v1, block_enforcement_v1, moderation_v1, shared_stories_v1, shared_communities_v1, and following_feed_v1.

All source-owned CONTENT_RELEASE_GATES are also false. The separate BINARY_COMMENT_VOTE_RELEASE_APPROVED interlock is false.

### 3.2 Important schema differences

| Contract | Primary | Staging | Release impact |
|---|---|---|---|
| posts.visibility and posts.community_id | Missing | Present | No safe shared public/private/Circle feed |
| comments.edited_at, deleted_at, is_pinned | Missing; primary uses updated_at and is_deleted | Present | Current shared comment query shape is incompatible with primary |
| reactions.tier and reaction_tier_source | Missing | Present | Primary cannot serve the explicit weighted-reaction contract |
| weighted_vote_revisions, weighted_vote_operations, tiered_post_votes | Missing | Present | Primary lacks weighted-vote persistence and revision/idempotency state |
| user_blocks and post_moderation_state | Missing | Present | Shared-content authorization cannot be proven on primary |
| TSRG evidence, candidate, and snapshot structures | Missing | Present in part | Live TSRG cannot be enabled against primary |
| Binary comment vote tables and RPCs | Missing | Missing | Comment-vote proposal is not deployed to either project |
| Stories, story views, upload registry and cleanup jobs | Present | Present | Schema foundation exists; real media authorization tests remain |

Primary communities and community_members are older than the current Circle API contract. The API expects privacy, is_active, membership_status, cover_image, language, location, mature-content and charter fields which primary does not have.

Both projects have Stories tables, a public profile-media bucket (2 MiB), and a private stories-media bucket (10 MiB). Their presence does not prove upload ownership, signed URL authorization, expiry, deletion, or cleanup works with real users.

### 3.3 RLS, grants, and database findings

- RLS is enabled on all 52 primary public tables and all 73 staging public tables.
- No direct public-table grants to anon or authenticated were found in either project.
- Force RLS is disabled on all public tables. This does not replace server authorization: the API uses a privileged service-role credential and must enforce access rules itself.
- No public SECURITY DEFINER function was found executable by anon or authenticated in either project.
- postgres default ACLs for public tables/functions/sequences are service-role-only. A separate supabase_admin default-ACL entry includes browser-role grants for future public objects. Confirm which owner will create future objects and review this default before creating exposed objects.
- Primary grants authenticated USAGE on the private schema while staging does not. Some private SECURITY DEFINER helpers are executable by authenticated. Reconcile the schema grant/helper contract before changing it.
- Supabase primary Auth advisor reports Leaked Password Protection Disabled. This is a Supabase Auth project setting, not a TypeScript change.
- Informational advisor findings include RLS-enabled tables with no policies, unindexed foreign keys, and unused indexes. Zero browser table grants means a no-policy table is not automatically exposed; each table still needs an owner/privilege inventory.

## 4. Subsystem status

### 4.1 Post reactions and weighted votes

Implemented in source: four-tier post vote types, a versioned own-vote API, recent-auth enforcement on writes, revision checks, idempotency operation IDs, stale-write conflict mapping, a client hook, and the PostCard integration.

Not released: the route is mounted but requires source-owned, environment, content, and server-database gates. The browser hook is only a client hint; the API independently enforces its gates. Primary lacks the revision/operation tables, tier columns, and weighted-vote RPC contract found in staging.

Next: reconcile schema from primary forward, verify RPC and function ACLs, then run two-user and concurrent-write tests. Only after that should the UI controls be enabled.

### 4.2 Comments and binary comment votes

Implemented in source: comment CRUD handlers, revision/idempotency-aware binary vote route code, a strict client API helper, and a PostgreSQL contract test that exercises the proposal in a disposable database.

Not released: CommentThread controls are intentionally disabled. The client helper is not wired into the visible controls. The SQL file supabase/proposals/comment_binary_votes_v1.sql is explicitly a proposal, not an applied migration. Neither connected project has vote tables or RPCs. Primary comment columns also do not match the current route query shape.

The proposal captures immutable author and voter parent-post positions, uses one current up/down vote per user/comment, stores operation receipts for replay safety, and defaults its database release interlock to false. Disposable PostgreSQL tests do not prove that live Supabase projects have the schema or authorization primitive.

Next: schema reconciliation, central content authorization, two-account Supabase tests, then UI wiring. Comment votes remain binary and must not use weighted post-vote RPCs.

### 4.3 TSRG and feed ranking

Implemented in source: weighted-agreement arithmetic with Mouth=0, Lunch=1/3, House=2/3, Life=1; a deterministic bounded-page heuristic scorer; candidate validation; ambiguous voter-row de-duplication; recency/topic inputs; author/topic caps; and an offline comment-cohort sensitivity module.

Not production-ready: the live scorer ranks one bounded candidate page, not a globally complete feed. Its weighted Wilson-style lower bound is a ranking heuristic, not truth probability or calibrated expertise. Current inputs do not establish verified claims, evidence quality, resolved predictions, problem-solving outcomes, or calibrated contributor expertise. The fixed score mix and 72-hour half-life are uncalibrated. The allocator is not connected to a complete live candidate/exposure pipeline. Comment cohorts are offline-only and have no privacy-safe online aggregate RPC or ranking consumer.

Do not add arbitrary trust weights, same-side downvote multipliers, or fixed anti-brigading penalties. Those need a versioned rubric, immutable input provenance, simulation, and outcome validation.

Next: restore primary schema and authorization prerequisites, build trustworthy evidence/outcome ingestion, compare scoring variants offline on controlled datasets, then add global idempotent/expiring snapshots and parity tests. Feed ranking must not optimize raw clicks or time-on-site.

### 4.4 Feed

The shared post feed read path and TSRG live path have independent source-owned interlocks set to false. This is intentional: the API uses service-role reads, so RLS does not automatically protect its queries. Primary lacks visibility, block, and moderation fields needed for safe shared-content reads.

Do not enable chronological fallback as a shortcut; it must use the same privacy and moderation predicates as the ranked mode.

### 4.5 Circles

The Circle API is source-gated off. Current API expects a newer Circle schema than primary has. Staging has the newer schema and membership status. Primary has leave/stewardship function foundations, but these do not complete Circle discovery, creation, joining, roles, restricted/private membership, or feed authorization.

### 4.6 Stories and media

Primary and staging Story schema foundations and private media buckets exist. The API includes media signature validation, upload registration, signed URL generation, and cleanup-job handling. Shared Stories remain release-gated. Required acceptance includes two real test accounts, ownership/isolation, private signed URL expiry, deletion, orphan cleanup, scheduled cleanup, and browser media playback. The scheduled cleanup workflow's latest run was skipped; do not assume it is running in production.

### 4.7 Deferred and optional work

Contact discovery belongs in Settings and needs explicit consent and privacy review. Real Human Coordination/Brain collaboration remains separately gated; keep it out of the critical content-voting/feed release until its own permissions, grant revocation, and two-user access/revocation tests pass.

## 5. Dependency-ordered completion plan

### Phase 0 — release baseline and guardrails

- Keep exact main SHA, full CI, and connected primary/staging migration inventories in the release record.
- Keep all 27 database flags false and all source interlocks false.
- Add central API regression coverage so the real root router—not only isolated route modules—proves sensitive surfaces stop at intended source gates.
- Keep Netlify and Cloudflare deployment settings untouched.

### Phase 1 — schema, grants, and content authorization

- Produce a migration-by-migration primary/staging diff for columns, constraints, indexes, triggers, functions, storage policies, and ownership.
- Reconcile migration history before writing any catch-up migration.
- Review server-role and default ACL behavior, SECURITY DEFINER functions, search paths, grants, RLS policies, and Storage operations.
- Implement one reusable server-side authorization contract for public/private/Circle visibility, blocks, moderation, owner identity, and deletion state. The service-role API must call it for every shared read and write.
- Prepare a staged migration and primary-derived backup/restore rehearsal. No migration is applied in this audit.

Acceptance: disposable PostgreSQL tests, read-only live catalog parity checks, and two-authenticated-account staging tests demonstrate same-owner, cross-owner, private, blocked, deleted, moderated, and Circle-membership boundaries.

### Phase 2 — comments and binary comment votes

- Align primary comment schema with the selected CRUD lifecycle contract.
- Review the idempotent comment RPC and immutable author/voter parent-position snapshots.
- Implement and test binary vote tables/RPCs, revision conflict semantics, operation replay, self-vote rejection, concurrent changes, and account-deletion cleanup.
- Wire the existing client helper into CommentThread only after the server schema/authorization contract passes.
- Keep aggregate/voter identity private; no public vote counts until separately approved.

Acceptance: real two-user staging tests and PostgreSQL concurrency tests; failed writes reconcile state without automatically retrying uncertain mutations.

### Phase 3 — post weighted votes

- Bring primary to the same approved weighted-vote schema/RPC contract.
- Prove one current vote per user/post, remove-first transitions where required, recent-auth writes, revision conflict handling, operation replay, and vote removal.
- Verify the React hook and mounted API route against real Supabase Auth tokens.
- Preserve the exact user tier mapping and do not mix comment votes into this contract.

Acceptance: concurrent multi-user vote changes, retries, stale revisions, forged IDs, and privacy tests pass.

### Phase 4 — TSRG evidence and expertise foundation

- Define auditable evidence contracts for verified claims, source quality, prediction probability/outcome, successful problem resolution, and contributor history.
- Require provenance, verifier/source type, rubric version, idempotency key, outcome time, and revocation/correction semantics.
- Build calibration only from resolved outcomes and report sample count/uncertainty. Do not infer expertise from profile text or clicks.
- Develop offline candidate formulas and compare against neutral chronological ranking and current live-v1. Test cold-start, positive/negative tiers, no votes, low volume, balanced voters, correlated voters, high-tier vs low-tier votes, and exposure imbalance.
- Treat comment cohort scores as a separate signal and never as truth, reputation, moderation, or author punishment by themselves.

Acceptance: reproducible score breakdown and recomputation from immutable inputs; calibration backed by resolved data; no arbitrary weights promoted to production.

### Phase 5 — global feed pipeline

- Complete the authorized candidate query and one consistent visibility/moderation predicate.
- Build globally bounded, cursor-stable candidate pages and versioned snapshots with idempotency, expiry, deterministic parameters, and reproducible ordering.
- Connect allocator and intent/habit personalization only after candidate pools and input signals are measured.
- Retain a chronological mode only when privacy and moderation predicates are identical to ranked mode.

Acceptance: multi-page parity, no duplicates/omissions, stable snapshots, per-author/topic limits, abuse simulations, load tests, and privacy tests.

### Phase 6 — Circles and Stories

- Reconcile the Circle primary schema before enabling create/list/join/approve/leave/role/transfer/charter operations.
- Test public, restricted, private, blocked, pending-member, removed-member, and owner-transfer cases.
- Run real upload, signed-read, delete, expiry, and cleanup acceptance for Stories with private media.
- Keep Contact Discovery in Settings and independently test permission/consent revocation.

### Phase 7 — final acceptance and sequential merges

- Run the complete product journey with at least two authenticated Supabase users and an unauthenticated client.
- Run unit, integration, PostgreSQL concurrency, browser E2E, privacy/security, build, and deployment-bundle checks on the exact PR head.
- Merge one PR at a time to main; rerun CI against each merge commit.
- Keep feature flags false until the matching live acceptance suite and owner approval pass.

## 6. Recommended PR sequence

1. Audit/guard PR: this report plus central API release-gate integration coverage.
2. Schema/security PR: approved forward-only primary schema contract and ACL/authorization remediation. Requires explicit migration/backup authorization before applying anything.
3. Comment PR: complete binary vote persistence, API/UI integration, and two-account acceptance.
4. Post-vote PR: complete weighted-vote primary persistence and UI flow.
5. TSRG evidence PR: evidence/outcome data path plus calibrated offline comparisons.
6. Feed PR: global snapshot/allocator integration and intent-based feed.
7. Circles/Stories PR: schema-aligned APIs and real media/membership acceptance.
8. Optional Real Human Coordination/Contact Discovery PR after core release; separately reviewed.

Each PR targets main, uses [skip netlify], and has its own exact-SHA CI gate. Do not create parallel PRs that change the same release contracts.

## 7. Explicit constraints

- No migrations or SQL writes were run during this audit.
- No feature flags or source-owned release interlocks were changed.
- No secrets, Auth settings, DNS, custom domains, or deployment settings were changed.
- No Cloudflare deployment occurred. Netlify remains untouched.
- No algorithm weights, trust values, or brigade penalties were changed.
- No real-user data was queried or copied; only schema, permissions, project-health, and feature-flag metadata were inspected.