> **Historical design snapshot (December 2026).** Current implementation and release status are recorded in `PROGRESS.md` and `docs/PRIMARY_STAGING_RELEASE_GAP_2026-12-13.md`. Live TSRG, shared feed and Brain collaboration remain release-gated. This document is not deployment approval or authorization to apply a proposal migration.

# TSRG vote schema reconciliation — 8 December 2026

## Scope and safety boundary

This is a read-only schema and migration reconciliation for the Brain Drain Supabase staging project, paired with a static source review of the repository. It does not read post/comment bodies or other user records. No SQL was written, no migration was applied, no feature flag was changed, no data was modified, and no migration file was created as part of the inspection.

The objective is to enforce the product boundary without changing direction:

- Original posts: weighted upvote/downvote with Mouth, Lunch, House and Life tiers.
- Comments and replies: binary upvote/downvote only.
- Parent-post positions may be used to describe reception cohorts, but not to infer truth, expertise, abuse or factuality.
- Shared feed and live TSRG remain disabled until account visibility, blocks, moderation and isolation are verified.

## 1. Live projects and migration history

Two linked Supabase projects are visible:

| Project | Ref | Status at inspection | Result |
|---|---|---|---|
| BRAIN-DRAIN-STAGING | `gscuwaoyipuujkbvdefr` | ACTIVE_HEALTHY | Migration ledger and schema metadata were read successfully |
| BRAIN DRAIN REDIT | `reemwkxwtchqsjjmtjuh` | ACTIVE_HEALTHY | Project metadata was read; migration listing timed out |

The staging migration ledger was read on 8 December 2026. It contains migration `0024_versioned_two_step_weighted_reactions` at version `20261204130100`, migration `0063_reassert_weighted_vote_legacy_revocations` at version `20261207093401`, and `0066_seed_general_legacy_topic_classification` at version `20261208082805`. The recorded ledger therefore reaches 0066.

This ledger is specific to staging. The primary project's migration listing timed out. Three subsequent read-only catalog/ledger/function queries also timed out. Its migration state and live vote schema therefore remain unverified; they must not be assumed to match staging, and no production migration decision can be based on the staging ledger alone.

The repository migration filenames and ledger names are not a one-to-one deployment history. The ledger includes renamed and timestamped entries; compare live function definitions, catalog state and actual recorded versions rather than replaying repository migrations by filename.

## 2. Live staging schema observations

Read-only catalog metadata on staging confirmed:

| Object | Relevant live definition | Contract implication |
|---|---|---|
| `public.comments` | Comment ID, parent/post IDs, author UUID, content and lifecycle timestamps; no author-position/tier snapshot columns | Comment creation currently cannot persist the immutable author cohort snapshot required by the proposed model |
| `public.reactions` | `target_type` accepts `post` and `comment`; includes `tier` defaulting to `mouth`, and `reaction_tier_source` defaulting to `legacy_default` | The generic reaction table still represents both target types; a stored Mouth default is not evidence of an explicit choice |
| `public.weighted_vote_revisions` | Composite key by user, target type and target ID; `target_type` accepts `post` and `comment` | Current weighted revision model is not post-only |
| `public.weighted_vote_operations` | Idempotency key by user and operation ID; stores target, desired direction/tier and revisions; `target_type` accepts `post` and `comment` | Current operation receipt model is not post-only |

The catalog reports zero rows in staging for `comments`, `reactions`, `weighted_vote_revisions` and `weighted_vote_operations` at the time of inspection. This is a staging observation only; it says nothing about the primary project's data.

The staging catalog reports RLS enabled on the inspected tables. `information_schema.role_table_grants` showed `service_role` has SELECT access to the four tables and did not report direct table grants for `anon` or `authenticated`; the database owner has its normal privileges. The `comments` table has SELECT, own-row INSERT and own-row DELETE RLS policies. The weighted revision/operation tables did not show corresponding end-user policies in the inspected `pg_policies` output.

This is an API-only model, not proof that service-role reads are safe. A service-role operation bypasses RLS; every server route using it must enforce verified identity, ownership, parent visibility, blocks, moderation and account isolation itself.

## 3. Current weighted-vote RPC boundary

Staging catalog inspection confirmed the current live set_weighted_reaction_two_step function is not byte-for-byte equivalent to the repository's current migration 0024 source. The repository source contains a caller-scoped advisory transaction lock on (user_id, operation_id) before target/revision locks; the inspected live staging function does not. Both functions still accept post and comment, and the live functions retain target-specific revision locking and operation-receipt lookup.

This drift matters for operation-ID reuse across different targets: the advisory lock in source migration 0024 serializes the receipt lookup, while the live staging function can reach the unique operation receipt insert in a different order and surface a uniqueness failure rather than a deterministic prior-receipt result. Same-target changes remain serialized by the revision row lock. Do not overwrite the live function from a source file until the exact primary/staging definitions, migration chain, constraints and intended operation semantics are compared.

The catalog inventory found only the two current weighted-vote RPCs executable by service_role. Legacy toggle_weighted_reaction and preview_reaction_state are also SECURITY DEFINER, but execute privilege was false for anon, authenticated and service_role in the inspected staging catalog. No triggers were found on reactions, weighted_vote_revisions or weighted_vote_operations; the only relevant trigger was the existing comments-count synchronization trigger. No additional direct reaction writer was identified in this read-only inventory.



Staging catalog inspection confirmed:

- `public.get_weighted_reaction_state(uuid,text,text)` and `public.set_weighted_reaction_two_step(uuid,text,text,text,text,bigint,uuid)` are `SECURITY DEFINER`.
- Both have a pinned `search_path=pg_catalog, public`.
- `anon` and `authenticated` do not have EXECUTE; `service_role` does.
- Both SQL function bodies still validate `p_target_type` against `('post','comment')` and contain a comment-target branch.
- The writer performs revision locking/CAS and replays completed operation IDs; these protections do not make the comment target contract correct.
- The SQL function receives `p_user_id` as an argument. The trusted API must bind that value to the verified Supabase session and must not accept a client-supplied owner ID.

Migration `0063` revokes legacy preview/toggle/setter paths and direct grants on the old `tiered_post_votes` table. It does not change the allowed target types or comment-target branches in the current versioned RPCs from `0024`.

The mounted API now has a post-only middleware guard: weighted comment GET/POST requests return `COMMENT_VOTES_BINARY_ONLY` before the SQL RPC is called. The same feature branch now hard-disables weighted comment availability in the client regardless of environment flags. The old tier dialog and weighted-comment hook have been removed from the component source. Only disabled binary up/down placeholders remain. These application guards do not modify the database function itself.

## 3A. Test interpretation

The PGlite migration tests under lib/tsrg/versioned-two-step-weighted-reactions.migration.test.ts and api-server/src/routes/weighted-votes.migration.test.ts still exercise the behavior of the existing migration 0024, including its acceptance of weighted comment targets. Those cases are now explicitly named **characterization tests for the known SQL gap**. They verify the existing migration behavior for audit/compatibility purposes; they are not a product acceptance criterion and do not authorize comment-tier voting.

The separate HTTP route tests verify the application-level contract: weighted comment reads/writes return COMMENT_VOTES_BINARY_ONLY before any SQL RPC. A future forward migration must change the database contract after both staging and primary histories are reconciled, then replace these characterization cases with DB rejection tests.

## 4. Comment creation and snapshots

The mounted comments route calls the service-only `create_post_comment_idempotent` RPC with the verified server-side owner UUID. The staging function locks the parent post, validates the parent comment and inserts the comment idempotently. It does not capture a parent-post agree/disagree position or tier provenance.

The live `comments` table also has no columns for those snapshots. The current comments GET representation does not expose cohort snapshots, and no binary comment-vote table was found in the inspected schema.

Therefore the four-channel cohort scorer remains an offline pure function. Its input contract is not yet supplied by a live server-owned comment/vote lifecycle.

## 5. Required target architecture — design only

No SQL is proposed for direct application here. The next schema design should preserve the existing user experience while separating two contracts.

### A. Weighted post votes

Keep weighted positions on original posts only. Preserve the revision/CAS and idempotency semantics after the SQL function and its tests are explicitly narrowed to posts. Any historical comment-target rows or operation receipts must be inventoried and preserved or quarantined; do not delete, backfill or reinterpret them automatically.

### B. Binary comment votes

Build a separate comment-vote API and storage model containing only `upvote` or `downvote`. It needs one active state per `(comment_id, voter_id)`, explicit removal, self-vote rejection, revision/CAS and idempotent replay. It must not use the post weighted-vote hook or RPC.

The data model should distinguish:
- an active-vote projection for the current binary state;
- immutable author parent-post position captured at comment creation (no author tier);
- immutable voter parent-post position captured when the binary comment vote occurs;
- optional voter parent-post tier and provenance for offline sensitivity analysis only; this is not a field or weight on the comment vote;
- operation history needed for retries/audit, with explicit retention and account-deletion rules.

Mouth remains a valid explicit selection for raw reception statistics but contributes zero voter-commitment mass in the separate diagnostic. A `legacy_default` Mouth remains part of the raw position-based reception count but is not an explicit commitment. Missing either position makes the raw cohort unclassified; missing, legacy or unknown tier provenance excludes only the optional sensitivity mass.

### C. Authorization and concurrency

All snapshot values and owner identifiers must be derived by the trusted server from the verified Supabase session and current server state. Clients may not submit voter IDs, author IDs, positions, tiers or claimed snapshots.

The transaction path must verify the target post/comment and current audience/block/moderation permissions. It must handle comment creation racing with parent-post position changes, two concurrent vote changes, duplicate requests, response loss, stale revisions, deleted comments and explicit removal. A completed idempotency key must return its original result rather than creating a new state transition.

RLS and grants are defense in depth; they do not replace checks in service-role routes or SECURITY DEFINER functions. Keep browser roles without direct write access to the vote tables. Ensure no function becomes callable by `PUBLIC`, `anon` or `authenticated` unintentionally.

## 6. Acceptance gates before any migration or UI exposure

1. Read the primary project's actual migration ledger and compare it with staging.
2. Reconcile every active writer, legacy function, trigger, grant, service-role caller and generated database type.
3. Take and verify a backup/restore point for the isolated staging database; rehearse rollback.
4. Add migration tests covering fresh install and upgrade from the actual existing schema, preserving any historical comment-target records.
5. Enforce weighted post-only behavior in the database function and API.
6. Add a separate binary comment-vote table, server API and immutable snapshots; no weighted comment writes.
7. Test forged user IDs, self-votes, two accounts, blocks, audience restrictions, moderation, operation replay, same-user concurrency, cross-user isolation, position changes, comment deletion and account deletion.
8. Keep shared feed, shared comments and live TSRG gates disabled until those checks and real-account staging tests pass.
9. Run the raw four-channel reception baseline and the separate explicit-tier diagnostic in read-only shadow only. Neither may change ranking until independently reviewed usefulness/resolution validation, exposure parity and manipulation testing justify it.

### Unapplied database-function proposal

A forward-function proposal now exists at supabase/proposals/0067_post_only_weighted_reaction_rpc.sql with a disposable PGlite test in lib/tsrg/post-only-weighted-reaction-proposal.test.ts. It narrows the two current weighted-vote RPCs to original posts, keeps table constraints/history intact, preserves the repository source advisory lock, and reasserts service-role-only execution. The PGlite test is synthetic local verification only. The SQL file is not under migrations, has not been run against either Supabase project, and must not be applied until primary-project history/function definitions are reconciled and a reviewed staging backup/rollback is verified.

## 6A. Binary comment-vote contract — proposal only

A new unnumbered proposal exists at `supabase/proposals/comment_binary_votes_v1.sql`, with a disposable PGlite test at `lib/tsrg/comment-binary-votes-proposal.test.ts`. It is not a migration and has not been applied to staging or primary.

Design details:
- The existing `create_post_comment_idempotent` RPC remains the comment creation path. An AFTER INSERT trigger writes the author's parent-post position once into a separate access-controlled snapshot table. Idempotent comment replay does not run the trigger again. Existing comments receive no inferred/backfilled position and remain unknown.
- Position is derived only from the user's parent-post `reactions.reaction_type`: exactly one upvote maps to agree; exactly one downvote maps to disagree; no row or conflicting rows remain NULL/unknown. Tier and `reaction_tier_source` are not used for raw position classification.
- One active `comment_votes` row per `(comment_id,user_id)`, with direction limited to `upvote` or `downvote`, voter parent-post position snapshot, and a revision. No tier, stake, confidence or aggregate fields exist.
- `comment_vote_revisions` preserves the revision after a vote is removed. `comment_vote_operations` stores immutable operation receipts keyed by `(user_id,operation_id)`; receipts preserve result revision/direction and the voter snapshot for the completed request.
- A shared snapshot helper locks the same `weighted_vote_revisions` row as the weighted post-vote RPC, after the parent post lock. This gives comment creation and voting a consistent serialization point relative to a user's explicit post-position changes.
- `set_binary_comment_vote` is desired-state based: up/down creates or switches the current vote; NULL removes it. Same-state requests are no-ops. Successful same-ID retries replay the receipt; reusing an operation ID for different intent is rejected; stale revisions fail with a serialization conflict. The unique active-vote key is not used as an idempotency substitute.
- A separate own-state RPC returns only the caller's direction and revision. It does not expose snapshots, voters, totals or any other account's state. Direct table grants are revoked, RLS is enabled with no client policies, and service-role function execution is the only server interface.

The mounted comments route now exposes a gated server contract for this proposal:
- `GET /api/comments/:commentId/vote` returns only the authenticated caller's own direction and revision.
- `PUT /api/comments/:commentId/vote` accepts only `direction` (upvote/downvote/null), `expectedRevision`, and `operationId`.
- Both endpoints use the existing `requireSharedComments`, verified Supabase Auth and canonical mapped identity middleware. They pass `req.mappedUserId` to the service-only RPC; there is no client-supplied account ID, position, tier, snapshot or vote count.
- The existing application auth limiter covers the `/api/comments` prefix. Responses are `no-store`.
- Revision and idempotency errors are mapped to stable 409 responses; self-vote/authorization is 403; missing/deleted comment is 404. Raw SQL details are not returned.

These handlers are still behind `CONTENT_RELEASE_GATES.sharedComments = false` and the existing deployment/database gates. No UI uses them, and no feature has been enabled. The HTTP tests are mocked contract tests; they do not prove the live Supabase functions exist or have the intended grants. A strict, unwired browser adapter now lives at `lib/api/comment-votes.ts`; it uses GET and generic `api.request` PUT (the API client has no put convenience method), enforces exact response keys and no automatic write retry, and its tests verify tier/snapshot/aggregate rejection. It remains unused until the feature gate and schema are separately approved.

Security hardening added after the initial proposal review:
- Internal snapshot, trigger and assertion helpers live in the non-public `tsrg_private` schema, not the exposed `public` API schema.
- The two public RPC wrappers are executable only by `service_role` and additionally validate the request JWT role as `service_role`, with `auth.uid()` required to be NULL. The authenticated account ID passed to the RPC is still derived by the backend from verified Supabase Auth, never supplied by the browser.
- Direct table grants remain revoked even from `service_role`; RLS remains enabled as defense in depth. Service-role bypass of RLS is explicitly handled rather than treated as authorization.
- PGlite stubs `auth.jwt()`/`auth.uid()` and tests both privilege grants and the runtime role guard. This remains synthetic: verify actual PostgREST JWT claims and function grants in isolated staging before any migration is applied.

The proposal intentionally does not persist the optional voter-tier sensitivity diagnostic. It is not required for binary comment voting or raw four-channel reception; adding it later would require a separate privacy-reviewed storage/retention decision. The SQL proposal itself adds no feed ranking, moderation, comment UI or aggregate read. The separately implemented HTTP API and client adapter remain gated/unwired and are documented above.

Synthetic PGlite tests cover author/voter snapshot timing, stable comment replay, unknown and ambiguous positions, tier-provenance independence, up/down/switch/remove, retries, operation-ID misuse, CAS conflicts, self-vote rejection, own-state separation, immutable receipts, RLS/grants and absence of comment tier fields. A separate CI job now runs `scripts/test/comment-binary-votes-postgres.ts` against an isolated PostgreSQL 17 service with independent pooled connections. It has passed tests for 24-way identical-operation replay, exact receipt replay after state changes, competing revision/CAS requests, position snapshot immutability, self-vote denial, JWT claim checks, RLS and direct service-role table-access denial. This validates the SQL source in a real PostgreSQL engine; it does not validate the connected Supabase project's live functions/grants, actual PostgREST JWT behavior, viewer visibility/block/moderation policy or two-account HTTP isolation.

## 7. Current disposition — 9 December 2026

- **Offline cohort and human-contribution scorers:** implemented and tested; no live score, feed influence, profile ingestion or ranking connection.
- **Post weighted-vote API:** post-only at the mounted HTTP/client boundary. The SQL layer still needs a reviewed forward correction because migration 0024 and staging's live writer continue to accept comment targets.
- **Binary comment vote API:** gated GET/PUT routes are implemented; strict client adapter exists but is not connected to the CommentThread UI.
- **Binary comment-vote database:** schema/RPC proposal exists only at `supabase/proposals/comment_binary_votes_v1.sql`. It has a separate binary-vote table, immutable author/voter position snapshots, revision CAS and operation receipts. Internal helpers are in `tsrg_private`; public RPCs are service-role only and enforce the service-role request claim. Disposable PGlite tests cover grants and runtime claims. No migration was applied.
- **Staging database:** read-only metadata on 9 December 2026 confirms the staging ledger reaches `20261208082805`, and the existing weighted vote schema still allows both `post` and `comment`. The inspected `comments` table has no cohort snapshot columns.
- **Primary database:** project metadata is healthy, but repeated migration/catalog read requests time out. Its actual migration ledger, live function definitions and table privileges remain unverified. Staging does not substitute for primary.
- **Real PostgreSQL:** the isolated PostgreSQL 17 CI suite passes independent-session operation replay, CAS races, snapshot and grant tests against repository SQL sources. **Connected Supabase checks remain outstanding:** actual PostgREST JWT behavior, live function grants, end-to-end two-account isolation, and live block/audience/moderation verification have not been completed.
- **Release interlocks:** shared comments, shared feed and live TSRG remain hard-off. The UI remains disabled. No deploy, live SQL write, or merge to default was performed.

**Conclusion:** offline and HTTP contract work is complete for this fragment. The database proposal has synthetic tests, but connected database history and security have not been reconciled. Do not apply SQL or enable a release gate until the read-only reconciliation and restore-tested staging sequence completes (the earlier `docs/SUPABASE_TSRG_RECONCILIATION_RUNBOOK_2026-12-09.md` draft is historical/uncommitted; see `docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md` and `docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md` for the current runbooks).
