# TSRG parallel QA audit — 16 December 2026

## Status and scope

This is a source-level QA and release-blocker record for the MindSpool TSRG work. It is deliberately non-activating.

- Integration target: `main`.
- Audited base commit: `faf71d27aa9b3472f662abb49fef2c1aa7f3f6c7`.
- Main-branch CI run at that base: GitHub Actions run `49798363392` completed successfully for lint, TypeScript, full unit/integration tests, dependency audit, production build, Netlify-safe artifact, Docker runtime smoke, PostgreSQL 17 comment-vote concurrency, PostgreSQL 17 TSRG snapshot concurrency, encrypted disposable PostgreSQL backup/restore, and Chromium/Firefox/WebKit E2E. The staging deploy/verify job was skipped.
- This main CI run predates this branch. CI for this branch is required before this work can be described as tested.
- No connected database schema, data, migration ledger, feature flag, environment variable or deployment was changed during this audit.

## Source correction in this branch

### Coordination risk is not moderation

The former `lib/tsrg/moderation-state.ts` naming described rows from `post_flag_state` as moderation state. That table supplies temporary brigade/ring damping values; it is not an actual moderator decision, a report outcome, block relationship, audience/visibility authorization or account restriction.

This branch:
- renames the pure helper to `lib/tsrg/coordination-state.ts`;
- names the fields and function around coordination signals;
- rejects missing, duplicate, unexpected or malformed signal rows, invalid damping values, invalid expiry timestamps and malformed candidate IDs;
- keeps the feed route's fail-closed behavior when coordination-signal input is missing;
- removes the misleading module and test names; and
- clarifies that a unique reaction row is not proof that the voter is an expert or trusted authority. The current scorer's hard-coded `1.0` factor is only a neutral arithmetic multiplier.

The runtime ranking formula, vote weights, feature gates, request order and candidate set are unchanged in this branch. A new migration proposal adds a per-post coordination-state lifecycle, but it has not been applied to either connected database.

## Current TSRG implementation boundary

### Bounded-window ranker

`lib/tsrg/live-v1.ts` is a server-side scorer for one cursor-bounded candidate page, not a globally ranked feed. The currently documented inputs include:
- explicit post-only reaction choices;
- recency;
- explicit followed-topic relevance;
- neutral engagement while normalized exposure telemetry is absent;
- ambiguity damping for duplicate/dual-direction voter rows;
- server-supplied coordination damping; and
- author/topic concentration caps.

It does not yet consume independently validated content quality, domain expertise, verified outcome, calibration, exposure fairness or rising-velocity inputs. It does not establish truth. The Home Feed's standard contract is not yet backed by a complete persisted TSRG ranking snapshot.

### Weighted agreement and the cold-start scale question

**Confirmed implementation detail:** the live `weighted-agreement.ts` path uses `z = 1.96` (95% Wilson-style lower-bound arithmetic) and the product's explicit weight mapping `Mouth=0, Lunch=1/3, House=2/3, Life=1`. With no weighted evidence, `estimateWeightedAgreement` returns `null`; the live-v1 ranker substitutes `0.5`. For one unanimous Life reaction, the lower-bound heuristic is approximately `0.2065432915`. Therefore, with all other inputs equal, the no-vote candidate scores above a candidate with one positive Life reaction. A regression test now locks this as a known defect so it cannot be mistaken for intended behavior.

The offline V3/V4/V5 candidates are not yet apples-to-apples with the live path: they use `WILSON_Z = 1.281551565545`, not 1.96; V3/V4 use a prior of 1.86 while V5 has no prior. Their score differences therefore conflate the prior policy and confidence parameter. A fair comparison must first hold constant the confidence parameter, the product tier weights, dampening, candidate population, and the no-evidence treatment, then compare only the prior choice. The 1.86 prior itself remains uncalibrated and must not be treated as a production default.

Next offline comparison must report at least: no evidence; Mouth-only; one positive/negative Lunch, House and Life; small unanimous positive and negative groups; balanced groups; high-volume groups; correlated/synchronized voter groups; a single large-mass voter versus many independent voters; and new/low-exposure creators. Compare score ordering and exposure outcomes separately. No candidate should be chosen based on synthetic monotonicity alone; independently adjudicated task outcomes and cohort fairness remain required.

### Binary comment-cohort signal remains offline-only

The founder's same-vote-group rule has a pure, unit-tested prototype in `lib/tsrg/comment-cohort-v1.ts`:

- It classifies binary comment votes into same-side upvotes, same-side downvotes, cross-side upvotes and cross-side downvotes using the comment author's parent-post position and each voter's immutable vote-time parent-post position.
- Its optional reception scorer requires an explicit weight policy and rejects a policy where same-side downvotes do not outweigh cross-side downvotes. It invents no production coefficients.
- The helper is explicitly offline-only. Repository-wide code search found references only in the helper and its unit tests; there is no import from the live API or feed ranker, no server aggregate RPC and no online ranking consumer.

The SQL migration contains private author-position and voter-position snapshot structures, but the database comment-vote interlock returns `false`; the application interlock `BINARY_COMMENT_VOTE_RELEASE_APPROVED` is also `false`. The comment endpoint returns only the authenticated account's own direction/revision. It does not return cohort aggregates or expose other voter identities. The author-position capture trigger collects only when the database release interlock is true, so existing comments do not have a valid historical author-position snapshot to backfill. Do not infer their original side from the author's current vote.

**Release conclusion:** the same-side-versus-cross-side rule is represented and unit-tested offline, but it is not operational in online comment ranking. Do not describe it as integrated or live. Before integration, require (1) author snapshots captured immutably at comment creation after explicit release approval; treat pre-existing comments with no snapshot as unclassified; (2) voter-side snapshots captured atomically at vote time; (3) a narrow, authorized server-only aggregation that never returns voter IDs or private stance rows; (4) a documented, validated weight policy with cold-start and anti-brigading tests; and (5) measured outcome/fairness validation before any ranking influence. The optional voter-parent-post-tier sensitivity fields in the pure helper are not captured by the current binary comment-vote schema and must not be silently inferred or mixed into binary comment votes.

### Remaining statistical limitations

Post commitment levels remain distinct from binary comment votes:
- Mouth = 0
- Lunch = 1/3
- House = 2/3
- Life = 1

The Wilson-style result is a weighted support/stance heuristic. Fractional, self-selected, potentially correlated voter mass is not a classical independent Bernoulli sample, so it must not be shown as a statistical confidence interval, probability of truth, verified quality or proof of expertise.

A scoring issue requires a deliberate, labelled comparison before any live policy is selected: the current ranker uses `0.5` as the no-vote support fallback, while low-volume unanimous positive weighted reactions can return a Wilson-style lower-bound value below `0.5`. With all other signals identical, that can cause a post with no vote evidence to rank above one with a small number of positive reactions. This is a cold-start scale discontinuity, not a demonstrated production defect or a reason to pick an arbitrary replacement.

Existing offline-only candidates are available in:
- `lib/tsrg/wilson-prior-candidate.ts` (V3);
- `lib/tsrg/wilson-prior-v4.ts` (symmetric prior also applied to the no-vote baseline); and
- `lib/tsrg/wilson-no-prior-v5.ts` (no prior).

They have synthetic directional/arithmetic tests, but none is an approved production policy. They still cannot solve correlated votes, self-selected commitment, minority correctness or missing identity/authority evidence. Do not switch the live scorer until a pre-registered comparison uses independently labelled outcomes and tests cold start, minority protection, manipulation and cohort fairness.

### Allocation and discovery primitives

`lib/tsrg/live-allocation-v1.ts` contains a deterministic 70/15/10/5 snapshot allocator. It is a selection primitive only: it needs validated, separately sourced Top quality, Rising velocity, exposure-qualified Fairness and Discovery eligibility inputs. The helper's synthetic tests do not create those data sources.

`lib/tsrg/human-contribution-v1.ts` is an offline-only candidate relevance layer. It cleanly separates explicit user intent, interest and task-evidence-backed capability, and keeps unknown capability neutral. It is a promising future contributor-matching input, but its experimental weights are uncalibrated and its source data, opt-out enforcement and API integration are not yet complete.

The persisted snapshot endpoint currently provides chronological candidate transport, not the completed 70/15/10/5 ranked feed. It is not a drop-in replacement for the regular `GET /api/feed` / HomeFeed cursor and response contract.

## Coordination-state lifecycle defect and proposed repair

A repository-wide code search found no application-side writer for `post_flag_state`. The foundation migration creates the table with default damping values but does not backfill existing posts or install a trigger for new posts. The feed adapter requires a complete state row for every candidate. Therefore, on a database where the table exists but has no manually populated rows, the gated TSRG page adapter always fails closed and falls back to chronological ordering.

This branch adds:
- `supabase/migrations/20261216150000_tsrg_default_coordination_state.sql`: idempotently creates the service-only table if absent, installs an AFTER INSERT trigger for future posts, and backfills existing posts without overwriting existing dampening values.
- An isolated PGlite integration test that applies the migration twice, verifies existing signal values are preserved, verifies the trigger creates default rows for new posts, and checks RLS/table grants.
- A synthetic server adapter contract test covering ranking order, no leakage of internal score/voter fields, incomplete coordination-state fallback, vote aggregate cap, malformed voter identities and mapped-topic personalization.

**Important limitation:** default damping values mean "no recorded coordination assessment"; they do not prove that a post is free of coordinated manipulation. No trusted production producer for brigade/ring signals was found. The migration is a proposed source change only; it has not been applied to primary or staging. The route's source-level release interlocks remain false.

## Connected Supabase verification — read only

Both projects returned `ACTIVE_HEALTHY`. Their schemas and migration histories are not equivalent.

| Required TSRG surface | Primary | Staging |
|---|---|---|
| `posts.visibility` and Circle association column | Missing | Present |
| Explicit post reaction tier/provenance columns | Missing | Present |
| `post_flag_state` coordination source | Missing | Present |
| `post_moderation_state` | Missing | Present |
| `user_blocks` | Missing | Present |
| Persisted TSRG feed snapshot tables | Missing | Present |
| TSRG domain evidence event table | Missing | Present |
| Server feature flags | Present | Present |
| `community_members.membership_status` | Missing (legacy role schema) | Present |

The current read-only table listings showed 52 public tables on primary and 73 on staging. The primary migration ledger contained 37 entries, while staging contained 83. Staging's latest TSRG-related migrations include private-by-default snapshot, snapshot retention, snapshot request lookup and authorized post-only weighted votes. These schema differences make it unsafe to activate the current TSRG route against primary.

Read-only SQL confirmed all 27 current server feature flags are disabled in both projects, including `tsrg_live_v1`, `tsrg_snapshot_v1`, `experimental_tsrg_feed`, `tsrg_phase1_data_collection` through `tsrg_phase8_corpus`, post visibility, moderation, blocks and weighted votes. The staging `tsrg_domain_evidence_events` count is currently zero, so live calibration against real, adjudicated outcome evidence is not available.

The primary Supabase security advisor also reports leaked-password protection disabled (WARN). It reports service-role-oriented tables with RLS enabled but no policies (INFO); these need a grant/access-path review, not blanket public policies. The performance advisor reports unindexed foreign keys and unused indexes; unused-index findings are not authorization to drop indexes, especially on a low-traffic/new pilot database.

## Release and regression gates

### P0 — must be complete before any live TSRG/feed activation

1. Reconcile primary and staging migration ledgers, actual schema, functions, triggers, grants, RLS and every writer. Do not apply staging-only migrations to primary by assumption.
2. Establish a primary-derived, encrypted backup and a successful isolated restore including Auth and Storage bytes; the CI disposable database restore is not this proof.
3. Complete a real signed-JWT/PostgREST two-account matrix for public/private/Circle access, both block directions, moderation states, removed users, Circle membership removal, snapshot replay, cursor viewer binding and revocation between pages.
4. Prove that authorization occurs before privileged candidate reads and before ranking; service-role access bypasses ordinary RLS.
5. Keep all source/config/database release interlocks disabled until those checks pass.
6. Resolve the vote support/cold-start discontinuity using the existing offline candidates and independently reviewed labels. No arbitrary weights or confidence claims.
7. Ensure missing/partial vote and coordination aggregates trigger the documented safe fallback; never interpret missing signals as clean/neutral proof.

### P1 — inputs and integration needed for the intended TSRG design

1. Establish provenance and lifecycle for verified claims, task outcomes, accepted corrections and domain-specific expertise. Interest, followers, self-declared tags, reaction volume and account age are not capability proof.
2. Implement exposure telemetry before Fairness ranking: deduplicated genuine rendered impressions, bounded retention, privacy/opt-out enforcement, anti-refresh inflation and aggregate-only ranker inputs.
3. Implement measured velocity before Rising ranking; no proxy based on raw comment/repost counts.
4. Integrate the 70/15/10/5 allocator only after each pool has a defined, audited source and the allocator can underfill safely.
5. Add an explicit response adapter from persisted snapshot items to the standard API/HomeFeed contract; prove duplicate-free, skip-free pagination while new posts, votes, blocks, moderation and membership changes occur.
6. Evaluate `human-contribution-v1` as an explicit-intent relevance layer only after trusted capability evidence, opt-out and privacy checks exist. It must not infer happiness, hunger, health, mood or other sensitive states.
7. Integrate the same-side/cross-side binary comment-vote cohort scorer only after the two release interlocks, immutable author-position capture, vote-time voter-position snapshots and a private server aggregate are complete. Preserve unclassified legacy comments, keep voter IDs and stances server-side, and validate the same-side downvote penalty against reasoned disagreement and brigading before assigning weights.

### P2 — measurable operation and long-run refinement

1. Collect independently reviewed predictions/outcomes before calibration or public domain reliability indicators.
2. Measure latency, query plans, rows scanned, ranking cost, snapshot retention/cleanup, invalidation and error rates at expected pilot load.
3. Test legitimate synchronized communities alongside simulated brigades; coordination suspicion should lead to reversible review, not automatic penalties.
4. Evaluate fairness across language, account age, network size and new/low-exposure creators without using age as a proxy for skill.
5. Keep Stories, Circles and Brain collaboration as separate product experiences with their own authorization models. Their data may help discovery only after their respective release gates pass.

## Test matrix for this branch and subsequent fragments

| Area | Existing evidence | Remaining acceptance |
|---|---|---|
| Coordination state | New pure-unit tests cover full/missing/duplicate/malformed rows, malformed IDs, bounded damping and invalid expiry. | CI on this exact branch; route fallback test against all failure cases. |
| Post reactions | Existing pure tests cover tier mapping, explicit provenance, unique voter rows, dual-direction ambiguity and synthetic directional monotonicity. | Real two-account/JWT writer and cross-device concurrency acceptance on a reconciled schema. |
| Comments | Separate binary contract and PostgreSQL 17 concurrency tests pass in CI. | Real connected API/SQL acceptance; keep comments separate from post commitment mass. |
| Ranking | Deterministic bounded-window tests, caps, recency/topic behavior and neutral fallback are covered synthetically. | Independent outcome labels, cold-start/minority review, cohort fairness and stable global pagination. |
| Allocation | Deterministic 70/15/10/5 pure tests cover quotas, scarce/empty pools, caps, deduplication, underfill and eligibility flags. | Trusted real candidate pools, measured exposure and velocity; no live pool until those sources exist. |
| Snapshots | PostgreSQL 17 CI covers idempotency, stable pagination, viewer isolation, revocation and cleanup. | Connected Supabase migrations/schema reconciliation and signed-JWT two-account acceptance. |
| Full application | Main baseline CI passed lint, types, tests, audit, build, Docker smoke, PostgreSQL concurrency, isolated restore and Chromium/Firefox/WebKit E2E. | Run the same required CI matrix on this branch; staging deploy job remains separate and is not approved by this audit. |

## Non-negotiable product constraints

- Keep TSRG online and server-authoritative; do not move ranking data or voter histories onto phones.
- Keep post commitment, comment reception, factual review, moderation, authorization, domain expertise and outcome calibration as separate concepts.
- Do not expose voter identities, trust multipliers, cohort graphs, coordination diagnostics, raw ranking scores or private signals to clients.
- Do not equate a high vote score with truth, a profile label with expertise, or a suspicion signal with abuse.
- Preserve MindSpool's original purpose: surface useful ideas and people across domains, help users develop their Brains and Circles, and reward demonstrated mutual benefit rather than raw popularity or time spent.

## Changes deliberately not made

No score weights/formula were changed; no live ranking or allocation was activated; no API release interlock or feature flag was enabled; no Supabase migration, SQL mutation, schema alteration, data collection, new resource, paid service or production deployment was performed.

## Post-merge verification — 17 December 2026

- PR [#106](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/pull/106) was squash-merged into main as [44a3d49](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/commit/44a3d49a2e5b1fa5ec949039b435c7940fb48a0d).
- The PR-head CI run [50013423858](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50013423858) passed lint, typecheck, unit/integration tests, dependency audit, production build, Netlify static artifact preparation, Netlify Function bundling, PostgreSQL concurrency, encrypted backup/restore, Docker smoke and Chromium/Firefox/WebKit E2E.
- The separate post-merge push CI run [50015030464](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50015030464) completed successfully on commit 44a3d49. All six jobs passed: lint/typecheck/test/audit/build, Docker smoke, PostgreSQL TSRG snapshot concurrency, PostgreSQL binary-comment-vote concurrency, encrypted backup/restore and browser E2E. A second push run [50015200488](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50015200488) was cancelled; it is not counted as a successful run.
- The Netlify mindspool project returned no deploy records and no active deploys. The PR title and merge commit contain [skip netlify]; the site-wide Build status has not been changed or verified by the available connector.
- No Supabase migration, schema/data write, migration-ledger write, environment-variable update or feature-flag activation was performed.

### Live feed and TSRG release blockers remain

- The primary database still lacks posts.visibility, posts.community_id, reactions.tier, reactions.reaction_tier_source, post_flag_state, post_moderation_state, user_blocks, the persisted TSRG snapshot tables, tsrg_domain_evidence_events, and community_members.membership_status. Staging has these structures; the two schemas are not interchangeable.
- All 27 server feature flags were verified false in both primary and staging.
- The source-level SHARED_POST_FEED_READ_RELEASE_APPROVED and TSRG_LIVE_RELEASE_APPROVED interlocks remain false. The shared feed is fail-closed; enabling a database flag alone cannot override these source gates.
- lib/tsrg/live-v1.ts is a bounded candidate-page scorer, not a global feed ranker. The 70/15/10/5 allocator and human-contribution scorer are not wired to the live feed. The binary comment-cohort helper remains offline-only.
- The known cold-start discontinuity remains documented: one positive Life reaction can produce a lower support heuristic than the no-evidence baseline. No uncalibrated prior or score change was activated.
- No trusted production brigade/ring signal producer or independently adjudicated domain-outcome corpus has been verified. The staging evidence-event table previously contained zero rows.

**Release decision:** the code QA and integration work in PR #106 is merged, but the live shared feed and live TSRG are not production-ready. Do not enable the source gates or database flags until schema parity, authorization, trusted signal provenance, calibration and fairness checks are complete.

### 18 December 2026 — cold-start support correction (source-only)

- The earlier cold-start test exposed a real ordering defect: the ranker used a one-sided Wilson lower bound for posts with evidence but substituted 0.5 for no evidence. A single positive Life vote therefore scored below an otherwise identical no-vote post.
- The source-only correction keeps the lower-bound diagnostic unchanged and adds the Wilson interval center as a separate support signal:
  `adjusted = (weightedShare + z² / (2 × evidenceMass)) / (1 + z² / evidenceMass)`, with the existing `z = 1.96` and existing `evidenceMass = totalWeightedMass × dampening`.
- No weighted evidence still returns `null`, which the ranker maps to neutral 0.5. Balanced evidence maps to 0.5. One positive Life vote maps to approximately 0.60327; one negative Life vote maps to approximately 0.39673. Dampening moves both directions toward 0.5. This preserves direction symmetry and monotonicity without introducing the uncalibrated 1.86 prior used by the offline V3/V4 candidates.
- The raw Wilson lower bound remains available as a diagnostic and is not relabeled as a truth probability. The adjusted center is a ranking support heuristic only; it does not measure factuality, expertise, authority or verified trust. Live v1 still supplies neutral arithmetic trust=1 and does not infer brigade/ring detection from these votes.
- Added deterministic tests for neutral cold start, positive/negative symmetry, balanced evidence, dampening and 10,000 synthetic directional-monotonicity cases.
- This fixes the arithmetic discontinuity in the source baseline only. The live feed, persisted TSRG snapshots, shared-content routes and all TSRG release gates remain disabled. Do not enable ranking or promote this heuristic without provenance-backed evidence, exposure-qualified inputs, independent calibration and real authorization acceptance.


## 19 December 2026 — connected-project revalidation

This section records fresh read-only observations from the connected primary and staging projects. It does not authorize migrations or release-gate changes.

### Primary versus staging schema

The projects report healthy status, but their migration ledgers are not equivalent: primary has 37 entries and staging 83; only 16 migration names match exactly. Do not replay migrations or repair ledger history by comparing counts alone.

The primary project is missing these relations required by the current feed/TSRG path:

- `post_flag_state`
- `post_moderation_state`
- `tsrg_feed_snapshots`
- `tsrg_feed_snapshot_items`
- `tsrg_domain_evidence_events`
- `user_blocks`

The primary is also missing `posts.visibility`, `posts.community_id`, `reactions.tier`, `reactions.reaction_tier_source` and `community_members.membership_status`. Staging has these relations and columns.

### Signal availability in staging

The following supporting relations exist in staging: `post_accuracy_label`, `post_velocity_hourly`, `user_tag_authority`, `topic_authority_grants`, `user_topic_affinity`, `user_cohort_fingerprint`, `tsrg_domain_evidence_events`, `tsrg_feed_snapshots` and `tsrg_feed_snapshot_items`. They currently contain no usable production/test signal rows. Staging has no posts, and no feed snapshots or snapshot items.

There is no feed exposure/impression relation in staging. Snapshot membership alone must not be treated as a verified impression: the snapshot can contain candidates that the viewer never scrolls into view. Until a server-verifiable exposure signal exists, the fairness pool must remain unqualified.

### Runtime implementation status

- `lib/tsrg/live-allocation-v1.ts` implements deterministic 70/15/10/5 quotas, eligibility, quality floors, author/topic caps, redistribution and interleaving. It is not wired into the live feed route.
- `api-server/src/routes/feed-snapshots.ts` currently materializes chronological candidate IDs in a single `top` bucket. It is a persisted candidate transport scaffold, not the complete TSRG allocator.
- `api-server/src/routes/feed.ts` remains hard-disabled by release gates. Keep it disabled until authorization, schema and signal acceptance pass.
- `post_accuracy_label` and `tsrg_domain_evidence_events` are intended quality/evidence inputs; `post_velocity_hourly` is a potential rising input; `user_topic_affinity` and authority tables are potential personalization/authority inputs. Their existence does not prove valid signal generation or calibration.
- `lib/tsrg/comment-cohort-v1.ts` is a pure cohort calculation helper. The same-side/cross-side vote-cohort signal is not yet backed by a live aggregate RPC or consumed by expert ranking. The proposal schema also needs to preserve the vote-time context required by the agreed policy; do not infer missing context after the fact.

### Safety and acceptance observations

Both projects have 27 server feature flags and none are enabled. Both have zero public tables without RLS and zero browser-role table grants/function EXECUTE grants in `public`. The primary security advisor still reports leaked-password protection disabled.

Primary has 2 Auth users; staging has 0. Both have zero Stories, zero story-media objects, zero story upload-registry rows and zero Brain collaboration grants. The private `stories-media` bucket exists in both, and server-side upload/signed-URL code exists, but real upload, signed-read, expiry and two-account tests have not been performed.

No migrations were applied, no feature flags were enabled, and no deployment configuration was changed during this revalidation.

### Required next sequence

1. Verify a real primary backup and isolated restore, including Auth and Storage.
2. Reconcile primary schema with reviewed forward-only migrations; do not copy staging's migration ledger.
3. Add/verify server-verifiable exposure data before qualifying the fairness pool.
4. Populate and validate quality, velocity, authority and topic-affinity signals using real server-side events and evidence; no synthetic values in production.
5. Implement the server candidate adapter and wire the allocator only after each pool has a documented signal definition, qualification rule and tests.
6. Implement the online comment-cohort aggregate with immutable vote-time context and explicit authorization.
7. Run real signed-JWT two-account acceptance for feed, comments, Circles, Stories, storage and Brain collaboration.
8. Keep all release gates closed until every prerequisite passes.
