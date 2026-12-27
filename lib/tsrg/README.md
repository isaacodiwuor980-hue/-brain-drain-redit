# Which ranking files are live

The app ranks with these only:

| File | Role |
| --- | --- |
| `live-v1.ts` | Feed ranking |
| `weighted-agreement.ts` | Vote weighting and confidence |
| `voter-standing.ts` | Weight of one account's vote |
| `coordination-detector.ts` | Brigade and ring detection |
| `coordination-state.ts` | Reading the stored flags |
| `index.ts` | Server utilities (rate maths, brigade statistics) |

Tier weights are in `../post-tiers.ts`.

Every other file is an experiment or an earlier version with its own tests.
Their formulas and weights differ from the live ones. Do not copy from them,
and do not assume a change there affects what anyone sees.

**Online runtime decision (9 December 2026):** TSRG computation is server-authoritative. The mobile/web client must not import this ranking library, download TSRG datasets, persist vote/cohort aggregates, or compute ranking scores locally. Synthetic fixtures and pure scorer functions are for CI/backend validation only; they do not run on users' phones. The mounted server feed route imports `rankLiveTsrgWindow`, but both shared-feed and live-TSRG source interlocks remain false. That prototype currently ranks one bounded cursor window rather than a globally stable feed; see `docs/TSRG_ONLINE_RUNTIME_ARCHITECTURE_2026-12-09.md` before any server-side activation.

The module also supplies isolated primitives for fixed-point stake mass, tag-specific authority gating, a cluster bonus and CUSUM. They are **not wired to voting or server-side ranking**, because the existing database and API do not supply trusted stake tiers, per-tag authority, cluster identities, velocity baselines, or ring evidence. No client authority is trusted, no stake ledger/schema migration is applied, no accuracy labels are shown, and no 70/15/10/5 or fairness guarantee is asserted. The provided code's label thresholds, fairness rotation, ring-detection assumptions, moderation effects, identity mapping, privacy, calibration, and appeal process require independent design and validation before production use. `bigint` accumulation is exact, but Wilson and decay use floating-point math and are not bit-exact across all runtimes. Fixed-point totals outside the exact JS conversion range are rejected instead of silently capped.

The supplied code is not safely deployable unchanged: its invalid-score sentinel is not idempotent under `sanitize`; user-dependent rotation does not prove equal exposure; ring components can be distorted by duplicate edges; and engagement-based scores cannot establish truth. The source schema also assumes UUID post IDs whereas this repository uses text IDs. Do not apply it to a live database without migration review and backups. This experiment is not a security boundary and must remain disabled until evaluated.

## Legacy arithmetic helpers — retained for compatibility tests, not canonical

`lib/tsrg/index.ts` contains a historical experimental stake scale (`Mouth=0.25`, `Lunch=0.5`, `House=0.75`, `Life=1`) and older authority/bridge helpers. This differs from the current product post-tier scale (`Mouth=0`, `Lunch=1/3`, `House=2/3`, `Life=1`) used by `weighted-agreement.ts` and the live-v1 prototype. Do not import or reuse the legacy scale for post reaction semantics, comment reception, or the human-contribution scorer. The old helpers are retained for offline simulations and compatibility tests only.

`lib/tsrg/feed.ts` and the unused `hooks/use-tsrg-status.ts` client hook have been removed. The status endpoint still reports `experimental_feed_available=false` with scope `online-clients-only`, but is informational only and not a security boundary. The server feed route separately has source-level release constants `SHARED_POST_FEED_READ_RELEASE_APPROVED=false` and `TSRG_LIVE_RELEASE_APPROVED=false`, so its live ranking path remains unreachable before shared post queries.

## V2 foundation (not deployed)

The additive `toFixedV2` and `fromFixedV2` helpers saturate while the original strict functions remain unchanged. `effectiveMassV2`, `canStakeDetailed`, `clamp01`, `authorityComposite`, `winningClusters`, `bridgingBonusV2`, `discussionDepth`, `jaccard`, `badFaithPenalty`, `quantizeCommentScore`, `detectRings` and `ringIdentityOverlap` are isolated helpers tested in `v2.test.ts`. The ring detector deduplicates edges and ignores self-edges; it is a heuristic and is not evidence of abuse. Lexical overlap is not evidence verification. These helpers are not connected to live reactions, reputation, moderation or feed rankings.

`supabase/migrations/0006_tsrg_foundation.sql` adds tables and a legacy-compatible reaction tier default, but creates no jobs, hooks, historical velocity, labels or corpus views. It is tested on a simplified in-memory PGlite schema in `schema.integration.test.ts` and is **not applied** to any Supabase database. Historical `mouth` defaults do not mean users chose a confidence stake. Budget mass is stored as fixed-point BIGINT, not decimal. A deliberately separate `tsrg_jobs` table avoids conflicting with an existing jobs table. New tables have RLS enabled and direct anonymous/authenticated grants revoked; service-role access still needs explicit authorization checks in any future API. Review data access, retention, cohort fingerprint privacy, account identity mapping, backup, rollback, and permissions on real Supabase before deployment. Rollback comments drop collected data and require approval and backup.

The nine-phase rollout is incomplete. No authority gating, confidence UI, bridging labels, slashing, scheduler, data-collection hooks, adversarial damping, corpus API or stress benchmark is enabled. Keep the live ranking gate disabled. Do not claim production readiness or real-world accuracy from these isolated tests.

## Server-side weighted agreement baseline (feature-gated off)

`weighted-agreement.ts` implements a separate raw, no-prior Wilson lower-bound heuristic over trusted distinct-voter weighted mass. It uses `evidenceMass = sum(weight) × dampening`, rejects duplicate voter IDs and non-finite inputs, and treats Mouth as zero-weight participation. Its dedicated regression checks 10,000 deterministic synthetic additions: adding positive mass cannot lower the score and adding negative mass cannot raise it (within floating-point tolerance). This is arithmetic validation only; it does not validate the trust factors, prove voter independence, detect Sybils or coordination, calibrate factual probability, or establish that any claim is true. The baseline is used only by the dormant `live-v1.ts` path, which remains hard-disabled behind server and deployment gates pending real identity, eligibility, anti-abuse and independently labelled validation.

The legacy `wilsonLowerBound` described below is a separate helper and retains its documented prior/sample-size monotonicity defect. Do not treat the newer arithmetic test as a repair or approval of that legacy aggregator.

## Offline stake aggregation V3

`stake-aggregate.ts` adds an isolated, unwired aggregate of explicit up/down tiers using the existing fixed-point `effectiveMass` and Wilson helper. It rejects duplicate voter IDs, wrong tags and malformed inputs; callers must independently authenticate identities, verify tier eligibility and obtain trusted authority for the exact tag. It does not resolve the 0.10/0.15 policy conflict, infer tier choices, perform detection, move points or enable ranking. Risk flags are synthetic inputs only.

**Release blocker:** the existing Wilson helper uses a prior in its proportion but raw mass for its sample size. At small mass, it can give a higher lower-bound score after adding down-mass: with up=0.35 and down=0 the result is approximately 0.0539, while adding down=1.95 gives approximately 0.1065. Down-only mass can also receive a positive score. These are calculations, not empirical probabilities of truth. The new regression documents the behavior rather than changing legacy scoring. Compare and review an additive alternative before any live use; no fairness, accuracy or monotonicity claim is warranted from this prototype.

## Offline Wilson-prior comparison V3

`wilson-prior-candidate.ts` is an additive, unwired experiment. Unlike `wilsonLowerBound`, it adds the same symmetric pseudocount to both the proportion and the effective sample size. It changes scores and is not a drop-in correction or an approved new policy. On 10,000 deterministic synthetic **nonempty** fixed-point input pairs the test checks that adding up mass does not decrease, and adding down mass does not increase, the candidate score (within floating-point tolerance). This is a test of those inputs, not a proof of general correctness or calibration.

The no-vote score is explicitly zero to match the existing cold-start convention; the positive prior makes the first down-only vote yield a positive score. This discontinuity remains a release blocker. A synthetic scenario with one maximally weighted Life vote opposed by 99 minimum-mass Mouth votes also shows the minority can be outweighed. This scenario assumes inputs rather than demonstrating eligibility, independence or real expertise. No algorithm is guaranteed to recover truth from confidence-weighted votes; verify against independently labeled cases and assess cold-start behavior before considering a rollout. Neither the existing function nor live feed is changed.

## Offline reviewed-answer summary V3

`summarizeCalibrationV3` is an additive, unwired arithmetic experiment for synthetic reviewed answers in one topic. It reports the number of answers, fraction matching supplied keys, and mean uniform-guess baseline (`1/K` separately for each question), or no result when empty. It rejects duplicate IDs, wrong-topic records and invalid choice indexes. It uses no real data and does not compute a probability of expertise or a gate, grant public labels or change vote weights. A 10,000-question deterministic uniform-guess fixture tests the baseline; a separate test illustrates that correct answers alone cannot distinguish genuine knowledge from a leaked key. Real guesses may be biased. Authentication, genuinely independent key review, question quality, cross-topic evidence, cheating prevention, privacy, accessibility and real-world validation remain unresolved.

## Offline interest V4

`interest-v4.ts` is an unwired alternative to V3. It avoids halving tiny floating-point weights before division: with one positive exposure of weight `Number.MIN_VALUE` and an equal prior, V3 returns 1 rather than 0.75 due to underflow; V4 returns 0.75. The old export is unchanged. In 500 ordinary synthetic cases the two agree within test tolerance, not a proof of universal equivalence. Caller provenance, opt-out, downvote semantics and real-world feed validation remain unresolved.

## Offline personalized ordering V3

`rankOfflinePersonalizedV3` combines caller-supplied topic interest and a supplied quality proxy using an explicit test weight, and delegates stable ordering to the existing offline pipeline. It has no default production weight, candidate retrieval, quota, eligibility or live wiring. Missing topic scores are neutral; with personalization off, the supplied interest map is not read. This local property alone is not backend opt-out, deletion, truthful quality, safety or expertise verification. The caller must provide trusted data and enforce permissions and privacy; no downvote is interpreted as disinterest by this function. No actual feed behavior is changed.

## Offline Wilson-prior comparison V4

`wilson-prior-v4.ts` is a separate, unwired comparison. It uses the same prior for no votes that V3 applies to nonempty votes, removing V3's explicit zero-vote jump. It delegates nonempty calculations to V3 and does not change legacy or V3. In 10,000 synthetic pairs including cold start, tested vote additions moved in the expected direction within tolerance. A positive initial value is a policy trade-off and not evidence of quality or truth; its impact on new posts, fairness, calibration and actual users is unverified. This candidate is not approved for production ranking.

## Offline 70/15/10/5 allocation V4

The owner approved **offline prototyping only**, with attention to both creators and topics. `feed-mix-v4.ts` allocates requested slots using largest-remainder rounding, chooses discovery, underexposure and rising reservations before top to avoid consuming their candidates, removes duplicates and backfills shortages with remaining eligible items. For a 20-item page this requests 14/3/2/1 slots; a 10-item page requests 7/2/1/0 because ties in remainder are resolved by section order, so discovery is not guaranteed on short pages. Output is grouped by section, not interleaved, and quotas are best effort. The hypothetical underexposure score equally combines reciprocal creator and topic exposure counts; missing exposure excludes that pool, but the counts and scoring are not validated or a fairness guarantee.

All candidates, eligibility, topic interests, quality, rising and discovery signals are supplied by a caller and are **not authenticated or independently verified**. The experimental quality floor and weight are explicit inputs. A high score or vote is not evidence of truth, expertise, moderation status or access rights. No inference from downvotes is implemented. Privacy-off does not read the supplied interest map, but this is not backend opt-out or deletion. This isolated helper has no production callers, candidate fetch, access checks, pagination, moderation, audited signals, exposure collection, cross-page allocation, model, feature flag, or live rollout. The owner has not authorized live feed wiring.

## Offline short-page discovery V5

V5 is an additive comparison: for pages of at least five items, when V4's largest-remainder allocation would reserve no discovery slot, it transfers one top slot to discovery. Thus 10 slots are 6/2/1/1, not the exact 70/15/10/5 ratio; a 20-item page remains 14/3/2/1. Pages below five use V4's allocation. This is a local test policy, not an approved production ratio. A discovery item is still not guaranteed if the eligible, above-floor pool lacks one; shortages use eligible top backfill. The grouped presentation, assumptions about input provenance, missing authorization, moderation, pagination and privacy limitations of V4 all remain. A 40-fixture pre-refactor digest checks V4 output equivalence for those synthetic cases; it is not a proof for all inputs. V5 is not connected to the app.

## Offline branch ranking experiment V1

`brain-branch-rank-v1.ts` is a separate rules-based experiment inspired by the proposed tree ranker; it does not cluster, use ML, read text or connect to the backend/feed. It blends caller-supplied quality and relevance per node, then adds weighted, damped descendant scores in a directed acyclic graph. Shared descendants contribute along each weighted path; the weights are assumptions, not observed traversal probabilities. It rejects malformed, disconnected, cyclic or oversized graphs and uses iterative processing and deterministic ties. Score inputs and output are not proof of factual truth, expertise, safety, satisfaction or fair exposure. It does not authorize graphs, obtain trustworthy scores, enforce privacy preferences, or map the existing database's graph to inputs. These and calibration/abuse/performance validation are required before use. No production weights or live activation are approved.

## Offline no-prior Wilson comparison V5

`wilson-no-prior-v5.ts` is an isolated arithmetic comparison, not a change to the legacy aggregator, client or feed. It uses the raw Wilson lower-bound formula with no pseudocount, returning zero both for no votes and for down-only mass. Its rationalized formula avoids cancellation for small positive fractions. In 10,000 deterministic synthetic mass pairs (up to 20 fixed-point units, including cold start), tests check direction of added up/down mass within floating-point tolerance; a normal-sized unweighted fixture is also checked against the conventional formula. This does not establish correctness for every input, ranking fairness, calibration, or performance with real data. Zero-evidence items tie down-only items and require a separate, explicitly reviewed discovery policy. The calculation treats mass as sample size: one weight-10 vote and ten independent unit votes are indistinguishable, so this is not a statistically justified confidence interval for weighted or correlated users. It does not resolve identity, stake eligibility, adversarial coordination or moderation. No real user data is collected and no live ranking is enabled. Compare alternatives using independently reviewed synthetic/adversarial and eventually independently labeled evidence before choosing a policy.


## Cursor-window score stability correction — 8 December 2026

`rankLiveTsrgWindow` previously normalized each post's engagement against the maximum engagement in the supplied candidate array. That made an otherwise identical post's score depend on which other posts happened to be included in the cursor page. The v1 experiment now holds the engagement contribution at a neutral 0.5 until a globally normalized, exposure-qualified signal is designed and measured. A regression test verifies score invariance when an unrelated high-engagement candidate is added to the window.

This fixes only the per-candidate score's page-composition dependency. The API still ranks a bounded chronological cursor page rather than constructing one globally ranked candidate pool; ordering can therefore still differ across cursor pages. Vote identity/independence, topic provenance, moderation/block policy, trusted authority inputs, fairness, cold-start, credible-minority handling and independent factual calibration remain unresolved. `rankLiveTsrgWindow` remains synthetic/experimental and the server/client TSRG release gates remain hard-disabled.

`bridgingBonusSymmetricV3` already exists in `lib/tsrg/index.ts` with a symmetric regression test in `lib/tsrg/symmetric-bridge.test.ts`. It remains an offline-only arithmetic helper; it is not wired into `live-v1.ts`, a live ranking endpoint, labels or trust decisions.


## Human-contribution matching and cohort-sensitive comment reception (offline only)

The isolated branch `codex/tsrg-human-contribution-v1-2026-12-08` adds two pure offline experiments:

- `comment-cohort-v1.ts` preserves four equal-weight raw counts for binary comment votes (same-side up/down and cross-side up/down). Mouth and valid legacy-tier voters remain in the raw counts. A separate commitment sensitivity view uses only explicitly selected parent-post tiers; Mouth contributes zero mass, and legacy defaults/unknown provenance never count as explicit commitment. The scorer has no 55:45 blend, arbitrary multipliers, confidence scalar or ranking adjustment. Both views are descriptive reception data, not truth, dishonesty, abuse, expertise or factuality scores.
- `human-contribution-v1.ts` compares structured post intent and difficulty with a user's separately represented topic interest, topic capability, intent affinity, challenge preference, explicit session goal, and user-selected routine fit. It also considers independently assessed quality, unresolved need, freshness, novelty and explicit social relevance. Its weights are an uncalibrated comparison fixture, not production policy.

The `16d4d568` implementation commit passed GitHub CI lint, typecheck, unit/integration tests, dependency audit, production build, and Chromium/Firefox/WebKit E2E. The client-side weighted-comment hard-disable and schema-reconciliation report in the subsequent commit require their own CI run. These experiments remain disconnected from feed collection, live ranking, Supabase writes, migrations, telemetry and live feature flags; no production vote write is authorized.

The weighted vote-state API rejects comment targets before invoking the SQL RPC, and the client component no longer contains the legacy weighted-comment hook or tier dialog. Only disabled binary up/down placeholders remain until a separate comment-vote storage/API path, authorization and immutable snapshots are implemented. Migration 0024 still accepts comment targets for direct service-role RPC calls; reviewed database reconciliation is still required before comment voting can be exposed. See `docs/TSRG_HUMAN_CONTRIBUTION_ARCHITECTURE_2026-12-08.md` for formulas, evaluation requirements and release gates.

Human-behaviour matching must not infer hunger, happiness, anger, consciousness, fatigue, depression, health or physiological state. Routine fit must come from an explicit user preference. Personalization-off must stop reading stored profile signals. Neither click prediction nor time spent is the product objective; measure independently reviewed useful contributions, question resolution, accuracy/corrections, constructive cross-perspective exchange, voluntary continuity, user-reported value and fairness.


- A post-only SQL function change is prepared only as an unapplied proposal in supabase/proposals/0067_post_only_weighted_reaction_rpc.sql. It has a disposable PGlite test, but is not a migration and has not been applied to staging or primary. The live staging set_weighted_reaction_two_step body also lacks an advisory operation-ID lock present in the current repository migration source; reconcile this drift and the primary migration history before any database update.


Human-contribution signal provenance: topic capability must carry explicit `independent_task_review` or `verified_task_outcome` provenance; quality must carry `blinded_usefulness_review` provenance. Runtime checks validate these declarations, not the underlying evidence records, so ingestion must independently verify them and exclude popularity, follower counts, raw reaction volume, exposure, clicks and future outcomes. For a cold-start topic with no task evidence, both capability and challenge-fit components stay neutral at 0.5, regardless of candidate difficulty or the user's selected stretch preference. The scorer does not allocate exposure or claim a fairness guarantee.


- Binary comment-vote storage is prepared only as an unnumbered proposal in `supabase/proposals/comment_binary_votes_v1.sql`. It reuses the current idempotent comment creation RPC via an AFTER INSERT snapshot trigger, stores the author's parent-post position separately, captures the voter's position at vote mutation, keeps one active binary vote per comment/user, and uses revision plus operation receipts. It is not an applied migration and has no client/API wiring. PGlite coverage is synthetic; real Postgres concurrency and two-account HTTP isolation remain unverified.


The binary comment-vote proposal now has a gated HTTP surface in `api-server/src/routes/comments.ts`: GET returns only the caller's own direction/revision, PUT submits desired binary state/removal with revision and operation ID. It uses verified Supabase Auth + mapped identity, strict payloads (no tier/user/snapshot), no-store and the existing /api/comments auth-rate-limit prefix. These endpoints remain unreachable while the shared-comment source release gate is false. No client hook/UI wiring or database deployment was performed.


A strict client adapter is now present at `lib/api/comment-votes.ts` with contract tests. It calls only the binary comment-vote GET/PUT endpoints, rejects extra response fields (including tiers, voter IDs, snapshots and aggregates), uses no-store, and disables automatic retries for writes. An uncertain write must be retried by the caller with the same operation ID. The adapter is not connected to the disabled CommentThread placeholders.


For rollout/evaluation discipline see `docs/TSRG_PRODUCTION_ARCHITECTURE_AND_GATES_2026-12-10.md` (superseding the uncommitted `docs/TSRG_OFFLINE_VALIDATION_PLAN_2026-12-09.md` note). For current primary/staging reconciliation status, backup/restore, real PostgreSQL tests, and promotion sequence see `docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md` and `docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md` (superseding the uncommitted `docs/SUPABASE_TSRG_RECONCILIATION_RUNBOOK_2026-12-09.md` note). Neither document authorizes live ranking or migration application.


A dedicated CI job now runs `scripts/test/comment-binary-votes-postgres.ts` against an isolated PostgreSQL 17 service. It tests independent-session operation replay, CAS races, immutable snapshots, self-vote and service-role authorization/direct-table denial. This validates the checked-in proposal against real PostgreSQL locking semantics, not the connected Supabase projects; those still require migration reconciliation and staged PostgREST/two-account checks.
