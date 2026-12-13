> **Historical design snapshot (December 2026).** Current implementation and release status are recorded in `PROGRESS.md` and `docs/PRIMARY_STAGING_RELEASE_GAP_2026-12-13.md`. Live TSRG, shared feed and Brain collaboration remain release-gated. This document is not deployment approval or authorization to apply a proposal migration.

# TSRG online runtime architecture — 9 December 2026

**Architecture decision:** TSRG is server-authoritative and online. The mobile/web client does not run the scoring engine, download TSRG datasets, maintain ranking aggregates, or decide feed order. The client submits valid user actions to the API and renders the server-returned feed.

This document supersedes any interpretation of prior "offline scorer" experiments as a proposed user-device architecture. Pure functions and synthetic fixtures may remain in the repository for backend unit tests and CI; they are not an on-device runtime, are not a reason to store TSRG data on phones, and must not be imported into the client bundle.

## 1. Runtime boundaries

### Client responsibilities

- Render the feed and the ranking/order selected by the server.
- Submit authenticated post reactions using the post-only weighted reaction contract.
- Submit authenticated comment votes using the separate binary contract when that contract is approved and released.
- Send explicit user preferences/session intent only where the user has chosen to provide them.
- Treat server responses as authoritative. Never calculate a competing TSRG score or infer a score from locally cached reactions.
- Do not persist TSRG-specific voter datasets, per-user vectors, cohort matrices, ring/brigade graphs, or ranking aggregates in browser storage or IndexedDB.

Normal page/content caching may continue only under the application's existing content privacy and offline-content policy. It must not become a local TSRG computation layer.

### Server responsibilities

The API and approved backend services own:

- Supabase Auth verification and canonical identity mapping.
- Content authorization before candidate retrieval and before protected vote reads/writes.
- Post weighted-reaction validation and aggregation.
- Binary comment-vote validation and aggregation, with no comment tiers or weights.
- Server-side ranking, versioning, pagination consistency, and privacy filtering.
- Moderation/eligibility checks, abuse controls, audit-safe event processing, and server-side personalization opt-out.
- Minimal aggregate persistence and cache invalidation where justified by measured load.

Service-role database access is privileged. RLS alone is not an authorization boundary for service-role reads. The server must apply the approved content-visibility rules, and any privileged RPC must enforce the required authorization within the transactional database boundary or use a verified centralized authorization primitive.

## 2. Existing implementation state

Repository inspection on 9 December 2026 found:

- `api-server/src/routes/feed.ts` imports `rankLiveTsrgWindow` from `lib/tsrg/live-v1.ts`. This is server-side code; the API fetches a bounded candidate page and post reaction rows before invoking the ranking function.
- The feed route has source-owned hard-off switches for shared feed reads and live TSRG. These remain false. The current staging authorization model is incomplete, so the route must not be activated.
- The current prototype ranks only the candidates in one cursor-bounded page fetched chronologically. It does not create one globally ranked candidate set, and page-to-page ordering can differ. Do not describe this as a finished global ranking/pagination implementation.
- The current candidate scorer uses explicit post tiers only. Comment votes are not part of its weighted post score. The current prototype combines quality (0.50), recency (0.25), followed-topic relevance (0.20), and a neutral engagement placeholder (0.05), then applies ambiguity, brigade/ring damping and rolling author/topic caps. These are experimental server coefficients, not the intended 70/15/10/5 section allocation, not calibrated production weights, and not a probability of truth.
- The comment cohort and human-contribution modules are pure experimental modules with tests; they are not wired to feed collection, the mounted feed API, live ranking, or Supabase writes. If retained, they must only be called by a server-side service after authorization and data provenance are established.
- The old client-side `orderFeed`/experimental sorter and unused client status hook have been removed. `HomeFeed` preserves server ranking order when the API tags every page as TSRG-ranked and otherwise chooses chronological order; it performs no local TSRG scoring.
- The production gates must remain off until the blockers in this document are satisfied.

**Data-model distinction:** `post_flag_state` currently supplies brigade/ring coordination-damping values only. It is not a moderation decision, a report outcome, a block table, or a visibility primitive. The feed prototype consumes those values as ranking dampers, but a separate verified authorization/moderation system must determine whether content is eligible to be retrieved or ranked at all.

## 3. Event and ranking flow

The intended online request path is:

1. Client requests a feed page with a supported mode and cursor.
2. API verifies the Supabase session when personalization or authenticated access is required.
3. API resolves the canonical application identity. Client-supplied user IDs, voter cohorts, moderation flags, trust multipliers, and ranking scores are ignored.
4. The future candidate query must enforce the approved public/private/Circle audience rules, account status, blocks, moderation, deletion and other eligibility rules before ranking. Current staging lacks the verified post audience/Circle association, block and moderation-decision structures needed to prove those rules.
5. Server retrieves only the trusted, relevant reaction aggregates needed for the candidate pool. Original-post tiers are accepted only with valid explicit-choice provenance. Legacy defaults are not reinterpreted as user commitment. The existing `post_flag_state` rows provide brigade/ring damping metadata only; they are not moderation decisions, block relationships or content-visibility authorization.
6. Server computes the selected, versioned ranking policy and stable pagination state.
7. API returns content and ordinary UI metadata. It does not expose private voter IDs, stance snapshots, trust values, internal moderation diagnostics, or raw TSRG ranking values as factual confidence.
8. Client renders the returned order. It does not re-score or re-order the page.

All authorization rules must be applied before ranking. A score, topic match, Circle relationship, or engagement signal must never make inaccessible content eligible.

## 4. Voting contracts

### Original posts: weighted reactions

- Position is explicit agree/disagree (presented through the product's post reaction UI).
- Commitment tiers are Mouth = 0, Lunch = 1/3, House = 2/3, Life = 1.
- These are post-only commitment signals. They do not establish truth, expertise, safety, or credibility by themselves.
- Preserve explicit tier provenance. A legacy default tier is not an explicit user choice.
- Keep the raw direction/reception and commitment mass conceptually separate for diagnostics.

### Comments and replies: binary voting

- Allowed states are upvote, downvote, and remove.
- There is no tier, stake, confidence, or weighted comment vote.
- One active vote per user/comment; server-derived identity; transactional operation ID and revision/CAS handling.
- Changing direction is a two-step action: remove the current vote, then select the opposite direction in a separate operation. A direct upvote-to-downvote or downvote-to-upvote transition is rejected.
- Comment cohort analysis, if later approved, uses immutable server-created author/voter parent-post positions. It is a separate descriptive diagnostic and must not silently change binary vote totals or feed ranking.
- The API and SQL release interlocks remain false until audience authorization, blocks, moderation, deletion semantics and real Supabase testing are complete.

### Target feed composition (not yet implemented)

The intended online server feed retains the 70% Top Truth / 15% Rising / 10% Fairness / 5% Discovery design. For a ten-post page, the owner-selected allocation is 6 / 2 / 1 / 1 when eligible candidates exist. The V5 pure allocator can produce this split in synthetic fixtures; it is not connected to the server route. Twenty slots use 14 / 3 / 2 / 1. These are allocation targets, not quality or factuality guarantees. Each section requires server-verified candidate eligibility, provenance, exposure data and moderation/visibility checks before it can be implemented.

The existing live window scorer is a different mechanism: it sorts the candidates already fetched for one chronological cursor page. It does not implement the four feed sections or cross-page global ordering.

## 5. Ranking and pagination requirements

A production online ranker needs more than a function that sorts one page.

The current `rankLiveTsrgWindow` prototype has a bounded cursor-window limitation. It uses the server-side page scorer described above, not the four-section feed composition. A production design must explicitly choose and validate one of these server-side strategies against the actual schema and workload:

- A deterministic, authorization-filtered candidate window with a documented limitation on cross-page global ordering; or
- A server-owned feed session/ranking snapshot that retains a stable candidate order for a bounded session; or
- A precomputed/server-materialized ranking key with versioned invalidation and keyset pagination.

Do not invent a table or migration before inspecting the real primary and staging schemas. Any server-side ranking snapshot must have a defined expiry, ownership, privacy boundary, cache invalidation rule, and behavior when a post is deleted, blocked, moderated, or made private mid-session.

All pagination keys must be stable for the selected strategy. Offset pagination must not be mixed with score ordering unless its duplicate/skip behavior is explicitly handled.

## 6. Computation and storage budget

Phone storage is not the location for TSRG state.

- Do not ship ranking corpora, voter histories, cohort matrices, model weights, per-user capability vectors, or moderation/ring graphs to phones.
- Do not put authoritative scores in local storage or IndexedDB.
- Store only server-side aggregates that are demonstrably needed for the selected algorithm.
- Prefer incremental aggregation for affected posts instead of rescanning all reactions on every feed request.
- Bound candidate and aggregate query sizes; when completeness cannot be established, fail closed or use an explicitly approved server-side fallback.
- Measure database query count, rows scanned/returned, ranking latency, cache hit rate, invalidation work, and memory before choosing materialization or background jobs.
- Do not create scheduled jobs, queues, replicas, or materialized tables merely because they seem scalable. Add them only after measurement shows they are required.

## 7. Human-contribution matching

Human-contribution matching also runs on the server if and when it is approved. The client may submit an explicit current-session goal and user-controlled preferences; it does not receive or process the full capability graph or internal scoring profile.

Requirements:

- Interest is not proof of capability.
- Capability must have verified, task-relevant provenance from repeatable, domain-specific tasks with recorded rubric and outcome versions. Automated evaluation is the normal assessment path; human review is optional for appeals, edge cases and sampled audits, not a permanent prerequisite.
- A missing history is neutral, not a negative quality signal.
- Personalization opt-out is enforced server-side before stored profile signals are read.
- No sensitive behavioural, physiological, emotional, or passive-device inference.
- Users can inspect and change explicit preferences.
- Matching must be tested for cold start, coverage and fairness before live use.
- Automated capability estimates require held-out calibration, task-variant robustness, provenance integrity, gaming resistance, drift monitoring and subgroup error analysis. Until those gates pass, keep capability private/neutral and do not publish expertise badges or make consequential decisions from the estimate.
- Placeholder weights in the current pure scorer are not production weights.

## 8. Validation strategy

Synthetic fixtures in CI are appropriate for testing deterministic server functions; they do not imply offline execution on a user's phone. The end-to-end validation target is the online API/database path.

### CI and disposable PostgreSQL

Test:

- Vote validation and post/comment contract separation.
- Duplicate/replayed operations and cross-target operation-ID reuse.
- Concurrent direction changes and removal with revision/CAS conflicts.
- Snapshot capture, immutability and unknown/null handling.
- Privilege boundaries, direct-table denial and function execution grants.
- Deterministic server ranking for fixed inputs.
- Stable pagination behavior for the chosen server strategy.
- No client import of server-only TSRG modules.
- No localStorage/IndexedDB writes for TSRG aggregates or user vectors.

CI PostgreSQL validates database behavior under the modeled roles and schema. It does not prove Supabase JWT interpretation, PostgREST exposure, production grants, or actual two-account isolation.

### Connected Supabase staging

Before any rollout, test with at least two distinct authenticated accounts and the real API/PostgREST path:

- Public content and every approved private/Circle audience case.
- Membership loss and restoration.
- Blocks in both directions.
- Deleted, hidden, locked and moderated posts/comments.
- Identity mapping failures.
- Service-role direct RPC attempts and direct table access.
- Concurrent requests, retries, stale revisions, and content deletion races.
- Feed pagination across ranking-session boundaries.
- Server-side opt-out and deletion behavior.

Primary must be inspected independently; staging is not proof of primary schema or migration state.

## 9. Release gates

Keep all shared-content, shared-comment and live-TSRG switches disabled until:

1. Primary and staging schema/migration histories are reconciled.
2. Product has approved audience, Circle, blocks, moderation and deletion rules.
3. Those rules are represented by verified schema and one centralized authorization boundary.
4. RLS, service-role functions, grants and PostgREST behavior pass security tests.
5. Post weighted and comment binary vote paths are isolated end to end.
6. Online feed ordering and pagination are stable under concurrency and mutation.
7. Privacy, opt-out, retention and deletion are tested server-side.
8. Backup/restore and rollback or forward recovery have been rehearsed.
9. CI passes on the exact PR head and connected staging tests pass.

No speculative migration, primary mutation, feature-gate activation, production dual write, merge or deployment is authorized by this architecture document.
