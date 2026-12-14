# TSRG v2: private-by-default authorization and persistent snapshots

**Status:** implementation proposal + pure primitives; not approved for connected-database application or live activation.  
**Target:** existing Supabase-backed MindSpool application. No replacement backend, paid queue, or client-side ranking store.

## Product policy

- Existing posts become `private` when the audience column is introduced. No legacy post is implicitly published.
- New posts default to `private` at the database level. The author may explicitly select `public`, `circle`, or `private`.
- A Circle post must reference exactly one Circle. A non-Circle post must not carry a Circle association.
- A Circle post is visible only to a current active member and its owner, subject to account, block, moderation and deletion checks.
- A missing or unrecognized audience is denied. There is no chronological fallback around an authorization failure.

## What this branch adds

1. `feed/PostCreator.tsx`, `lib/types.ts` and `lib/api/feed.ts`: Private/Public/Circle audience choice behind a source-owned UI gate; legacy/offline posts default to Private. `api-server/src/routes/posts.ts` validates Circle IDs and calls a service-role-only idempotent writer. Circle publishing requires current membership. New posts remain pending moderation.
2. `lib/tsrg/eligibility.ts`: pure fail-closed eligibility policy oracle and tests. It is a testable policy model, not the production authorization boundary.
3. `private.can_view_post_v1`: one database authorization predicate shared by candidate generation and every persistent snapshot page read.
4. `lib/tsrg/snapshot-allocation.ts`: deterministic whole-snapshot 70/15/10/5 allocation, largest-remainder quota rounding, first-pool deduplication and deterministic underfill redistribution.
5. `api-server/src/lib/tsrg-cursor.ts` and `tsrg-snapshot-store.ts`: HMAC-SHA256 signed, viewer-bound, expiring opaque cursor plus typed create/read adapter. It rejects tampering, expired tokens, malformed payloads and cross-viewer replay.
6. `supabase/migrations/20261213170000_private_by_default_tsrg_snapshots_v1.sql`: forward-only proposal adding private-by-default audience columns, two-way block edges, pending moderation, idempotent audience-aware post creation, candidate and snapshot RPCs, evidence ledger and server-owned snapshot tables. It enables RLS and revokes direct client grants.
7. An append-only, source-versioned domain evidence ledger and private derived expertise view. It reports Brier calibration only after 20 resolved predictions and keeps verified, contested, debunked, honest-error and accepted-correction evidence separate. These metrics do not yet affect ranking.
8. Tests cover visibility, private-owner reads, Circle membership, both block directions, moderation, account standing, quota rounding, pool underfill, duplicate suppression, cursor tampering, expiry, viewer binding, snapshot idempotency/revocation, audience-aware post creation and domain-separated evidence calibration.

## Required online request path

The API currently uses a service-role PostgREST client. That key bypasses ordinary RLS, so the existing client cannot be used as proof that a row is authorized. A feature flag is also not an authorization check.

The production path must be:

1. Verify the Supabase Auth bearer token and map the canonical Auth UUID. Never accept a caller-supplied `viewer_id` as identity.
2. Call one narrow, transactionally consistent database candidate operation with that verified identity. Guest requests pass no viewer identity and may receive only public content.
3. Resolve the current post audience and owner; reject unknown or NULL values.
4. Resolve the current author/viewer account state, moderation/removal state, two-way block edges and current Circle membership. Staging's `community_members.membership_status` differs from primary, so this must be normalized during schema reconciliation rather than guessed by the API.
5. Apply all eligibility predicates before loading votes, reputation aggregates, ranking features or candidate counts.
6. Rank only eligible rows. Do not send client-controlled authority, dampening, rank, cohort, or exposure values to the scorer.
7. Materialize a bounded per-viewer snapshot with scorer/allocator versions, seed, expiry and ordered post IDs. Persist positions and bucket labels, not raw trust evidence.
8. Return a signed cursor bound to viewer ID, snapshot ID, next position and expiry.
9. On every page, re-check current visibility, membership, blocks, account state, moderation and deletion. A revoked item is silently skipped; do not reveal its ID or a dropped-item count. An expired snapshot returns a typed restart response.
10. Never serve a cached snapshot to another viewer. Snapshot reads and cleanup remain server-only.

Because the current API server is service-role-only, the candidate RPC must be a narrowly granted service operation. It must derive the caller's viewer UUID from verified middleware state, enforce explicit ownership/audience predicates inside the database transaction, and never expose a generic privileged query. Alternatively, replace the service-role read for this path with a request-scoped client carrying the verified user JWT and let RLS enforce row access. Do not assume RLS protects the existing service-role client.

## Snapshot semantics

- The 70/15/10/5 ratios apply to the whole snapshot, not independently to every page. For an 80-item snapshot, nominal quotas are 56/12/8/4.
- Integer quotas use largest remainder with fixed bucket-order tie-breaking.
- Candidate IDs are deduplicated across pools. First eligible pool wins.
- If a pool is short, unused slots are redistributed deterministically to the least-served remaining pool. If all pools are short, the snapshot is shorter; never pad with an unauthorized or below-floor item.
- Position is the stable ordering key. New votes or posts do not reorder an existing snapshot.
- Cursor claims are signed with an environment secret of at least 32 bytes. Keep signing-secret rotation/versioning in deployment configuration; never put it in the client.
- Define bounded snapshot lifetime and per-viewer retention before enabling the tables. Cleanup must be idempotent and batch-limited.
- A deleted post cascades its snapshot item. The page reader must treat missing items as revoked and advance safely.

## TSRG evidence model

Keep four concepts separate:

### Post reaction support

Mouth/Lunch/House/Life express the user's selected commitment tier. The existing normalized weights are 0, 1/3, 2/3 and 1. This is fractional support mass, not independent Bernoulli observations.

### Statistical confidence

A classical Wilson interval assumes independent Bernoulli trials and an integer sample count. Weighted, self-selected, correlated reactions do not satisfy those assumptions. The existing Wilson-style lower-bound helper is only a ranking heuristic; do not label it a probability of truth or a calibrated confidence interval. Compare it offline against prior-based shrinkage and a conservative effective-sample-size alternative, then validate against independent outcomes.

### Comment reception

Comments remain binary upvote/downvote/remove. Cross-group disagreement is not proof of low quality. Comment text is not fed to an expensive LLM for every event. Use structured evidence such as accepted task outcomes, correction history, citations/evidence review, and independently verified problem-solving results.

### Domain-specific expertise

Maintain separate evidence per domain/topic. The new ledger records source ID/version, evidence digest, verification method, verifier, rubric version, outcome and idempotency key. It stores no comment text and no raw attachments. A derived private view exposes Brier calibration only after at least 20 resolved binary predictions; below that threshold calibration is unknown, not zero. It separately reports verified solutions, verified claims, contested-unresolved claims, debunked claims, honest incorrect outcomes and accepted corrections. A contested claim is not a debunked claim. This is an evidence inventory, not a production authority score, and it does not affect feed ranking yet. Missing history is neutral. Self-declared tags are discovery hints, not authority. Do not publish expertise badges or use evidence metrics for consequential routing until held-out calibration, subgroup error analysis, appeals and drift checks pass.

## Anti-brigading and fairness

- Enforce one current post stance per user/post and one current binary comment stance per user/comment.
- Use idempotency keys scoped to authenticated user + operation, persist request hashes, and reject same-key/different-payload replay.
- Re-check current authorization before returning a prior idempotency receipt.
- Treat co-voting clusters, burst timing and account similarity as weak reversible signals, not proof of Sybil identity.
- Keep dampening server-derived, time-bounded, versioned and auditable. Do not silently erase votes or permanently label users from a heuristic.
- Measure rendered exposure separately from API-served rows. If render telemetry is unavailable, call the metric served impressions, not exposure.
- Cap author supply and deduplicate repeated impressions. Respect personalization opt-out and data deletion. Do not infer sensitive attributes or use small identifiable cohorts.

## Schema reconciliation blockers discovered

Primary and staging are not schema-equivalent:

- Primary `posts` has `updated_at`; staging's inspected table does not.
- Primary `communities` has `is_private`; staging has `privacy` and `is_active`.
- Staging `community_members` has `membership_status`; primary's inspected table does not.
- Neither project currently has the required posts audience column, `user_blocks`, persistent feed snapshot tables or a dedicated moderation-state table. This PR proposes those structures, the candidate RPC and domain evidence ledger; they are not yet applied.

The proposal migration intentionally avoids assuming the differing community privacy or membership-status columns. It adds the common audience/Circle relationship and new server-owned tables. It does not pretend to solve account suspension or moderation state. Those facts must be normalized and enforced in the candidate RPC before shared reads are enabled.

The existing primary migration history is already in a failed/divergent state. Do not apply this migration directly to primary or staging until an ordered forward-only reconciliation has been reviewed, backed up and rehearsed against both actual schema variants. Do not use `db reset`, replay the whole migration directory, or enable the feature flags as a shortcut.

## Adversarial acceptance matrix

| Scenario | Required result |
|---|---|
| Existing row has NULL/unknown audience | Deny; migration backfills to private |
| Owner reads own private post | Allow if account and moderation state permit |
| Other account reads private post | Deny |
| Guest reads public post | Allow only after all public eligibility checks |
| Non-member reads Circle post | Deny |
| Member leaves Circle between pages | Newly revoked items skipped on next page |
| Either side blocks the other | Deny |
| Author suspended/deleted or post hidden/deleted/pending | Deny |
| Cursor changed or replayed by another viewer | Reject |
| Snapshot expires | Return restart; do not silently change order |
| Same post appears in two candidate pools | Include once |
| One pool is empty | Redistribute only among remaining eligible pools |
| All eligible pools are short | Return a short page |
| Concurrent votes/new posts | Existing snapshot order remains unchanged |
| Replayed vote idempotency key after block/removal | Re-check access before returning receipt |
| Legitimate coordinated community | Measure false-positive rate; no automatic permanent penalty |

## Release gates

Keep shared feed, live TSRG, Circle sharing and weighted voting disabled until all of the following are evidenced:

1. Primary/staging migration histories reconciled and the proposal migration rehearsed on both actual schema variants.
2. Audience, block, Circle membership, account state and moderation predicates are enforced by one trusted candidate boundary.
3. Two real Supabase Auth accounts pass the full authorization matrix through the actual API/PostgREST path.
4. Snapshot create/read/expiry/cleanup and cursor replay tests pass against connected staging.
5. Concurrent mutation tests show no duplicate/skip within a snapshot and no revoked content leaks across pages.
6. Scorer and allocator versions are pinned per snapshot; independent outcome calibration and cold-start behavior are measured.
7. Backup/restore and forward recovery are verified for the actual Supabase project, not only disposable PostgreSQL.
8. Exact-head CI passes; deployment and rollback procedures are verified.

**Current status:** pure primitives and CI tests are being added on a review branch. The migration is a proposal only. The existing feed endpoint remains source-gated off. This is deliberate until the missing authorization and moderation facts exist in both connected schemas.


## Snapshot retention follow-up

The forward-only migration `20261213190100_tsrg_snapshot_retention_v1.sql` adds a bounded cleanup function for expired snapshots. It uses the `(expires_at, id)` index and `FOR UPDATE SKIP LOCKED`, caps manual batches at 5,000 rows, and is executable only by `service_role`. An `AFTER INSERT` trigger opportunistically removes up to 100 expired snapshots whenever a new snapshot is created; cascading foreign keys remove its item rows. This avoids a paid scheduler or new service. If the system is idle, expired rows remain until the next snapshot insert or an explicit service-role cleanup call. The migration is forward-only and depends on PR #54's snapshot schema; it is not applied to either connected project.
