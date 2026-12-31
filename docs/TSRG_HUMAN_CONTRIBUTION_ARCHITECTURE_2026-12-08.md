# TSRG server-side human-contribution and cohort-sensitive discussion architecture

**Runtime direction:** Any eventual TSRG cohort analysis and human-contribution matching execute server-side only. The current pure modules are unmounted experiments used for CI/backend evaluation; they are not a phone-side runtime and must not be imported into the mobile/web bundle or backed by local TSRG datasets. They are not connected to live ranking, API routes, database writes, or user-event collection. Experimental coefficients are not production policy. See [the online runtime architecture](TSRG_ONLINE_RUNTIME_ARCHITECTURE_2026-12-09.md).

## Product objective

TSRG should optimize for productive intellectual tension and mutual knowledge value, not raw clicks, attention, time spent, or the manufacture of anger. It should match a post to people who may answer accurately, solve a problem, contribute useful experience, generate ideas, or advance a substantive disagreement.

The surface remains simple:

- Original post: upvote/downvote plus the existing weighted post reactions Mouth, Lunch, House, and Life.
- Comment and reply: ordinary upvote/downvote only.
- Discussion: familiar nested thread. No visible argument graph, mandatory argument labels, or extra debate controls.

The weighted tiers apply to the original post only. The tier scale retained from the product's current TSRG documentation is Mouth = 0, Lunch = 1/3, House = 2/3, Life = 1. A tier is a contribution/commitment input, not a truth label or calibrated trust score.

## 1. Cohort-sensitive comment reception

### Contextual cohorts

Cohorts are calculated separately for each parent post. They are not permanent identities, ideology labels, or long-lived user groups.

For a particular comment:

- The comment author's explicit agree/disagree position on the parent post is captured when the comment is created. The author's tier is not part of the cohort contract.
- A comment voter's explicit agree/disagree position is captured when the binary comment vote is cast. A separate optional snapshot may retain that voter's own parent-post tier and provenance for a server-side sensitivity diagnostic only, if separately approved.
- The comment voter chooses only upvote or downvote on the comment. No weighted tier is offered for the comment vote.
- If either position is missing, the vote is unclassified and does not get assigned to a side. Tier presence/provenance does not affect raw four-channel classification.
- Snapshot timing must be explicit. Later edits to a user's post reaction must not silently rewrite the interpretation of historical comment votes. A separately designed, audited recalculation policy would be required to change historical cohorts.

### Four independent signals

| Voter position relative to comment author | Comment vote | Interpretation |
|---|---|---|
| Same side | Upvote | Same-side upvote reception |
| Same side | Downvote | Same-side downvote reception |
| Opposite side | Upvote | Cross-side upvote reception |
| Opposite side | Downvote | Cross-side downvote reception |

The original product hypothesis was that same-side downvotes may represent stronger peer rejection and opposite-side downvotes may more often reflect position disagreement. That interpretation is not established. The scorer keeps all four channels descriptive and equal-weighted; it does not encode stronger/weaker meanings. Validate each channel independently against blinded usefulness and resolution outcomes before proposing any differential weight. Reception is not proof that a comment is true, false, dishonest, abusive, or harmful. A valid minority criticism must not be automatically demoted because its author's own side dislikes it.

### Current pure module implementation (not mobile runtime)

File: `lib/tsrg/comment-cohort-v1.ts`

The scorer accepts pre-authorized, server-derived observations with immutable position snapshots. It does not inspect comment text.

The baseline is a **four-channel, equal-weight binary reception matrix**:

| Voter position relative to comment author | Comment vote | Raw count |
|---|---|---|
| Same side | Upvote | +1 in same-side upvotes |
| Same side | Downvote | +1 in same-side downvotes |
| Opposite side | Upvote | +1 in cross-side upvotes |
| Opposite side | Downvote | +1 in cross-side downvotes |

Every valid, distinct, non-self binary comment vote with both positions present contributes exactly one to one raw channel. Mouth votes remain represented in these counts. Legacy tier defaults also remain represented in the raw reception matrix when the position snapshot itself is valid. Missing positions remain unclassified rather than being guessed.

A separate **voter-commitment sensitivity view** is calculated alongside the raw matrix, never in place of it. It uses each comment voter's own tier on the parent post, not the comment author's tier and not a tier on the comment vote. The tier masses are Mouth = 0, Lunch = 1/3, House = 2/3, Life = 1. This diagnostic includes a voter only when the voter's parent-post tier provenance is `explicit_choice`. `legacy_default` and `unknown` provenance never contribute commitment mass, even if a stored tier value exists. An explicitly selected Mouth tier increments the explicit-tier and zero-commitment counters, contributes to the raw channel, and contributes zero to commitment mass.

The output deliberately contains no 55:45 blend, 1.5/0.5 multiplier, pseudocount, calibrated confidence, or `rankingAdjustment`. The commitment-weighted view is a sensitivity analysis only: it is not a weighted comment vote, and it must not affect ranking, visibility, moderation, author reputation, truth labels, or the displayed vote total. Reception is not factual correctness or civility.

The implementation excludes duplicate active voter rows and self-votes in full and reports data-quality counters. It accepts only the author's parent-post position; an extra author tier field is ignored. It returns four raw counters, four separate voter-commitment masses, tier-provenance counters, and unclassified/duplicate/self-vote counters. No cohort is inferred from comment text or a user's general profile.

**Validation rule:** preserve the raw equal-weight matrix as the baseline. Any future non-neutral use must be separately proposed and compared against independently blinded usefulness/resolution judgments, with topic/cohort exposure parity and coordination/manipulation tests. No minimum sample-size number or non-neutral coefficient is assumed by this implementation.

The production data path must still ensure:
- Server-derived identity, author-position snapshots and voter-position snapshots. Never accept client-supplied cohort identity or trust values.
- At most one active binary comment vote per account/comment, with a safe revision/idempotency protocol.
- Cohort denominators and privacy-safe reporting; no small-cell disclosure or public voter identity.
- Anti-brigading, Sybil, coordinated-network and duplicate-account resistance. Cohort comparison alone is not anti-brigading.
- No inference that same-side rejection means a person is dishonest or abusive. Actual abuse handling requires reporting, blocking and moderation safeguards.
- Separate measurement of peer reception, cross-perspective acceptance, and independently validated answer quality.

## 2. Human-contribution matching

File: `lib/tsrg/human-contribution-v1.ts`

This pure experimental scorer compares a structured post candidate with a user profile and optional, explicitly selected session context. If retained, it is invoked only by an authorized server-side matching service; it is not a browser or mobile dependency.

### Structured contribution intents

- `accuracy`: precise answers, verification, evidence and explanation.
- `problem_solving`: difficult questions, troubleshooting and unresolved challenges.
- `debate`: substantive disagreement and examination of assumptions.
- `idea_generation`: open-ended creativity and innovation.
- `experience_exchange`: practical knowledge and lived/professional experience.

The current app's `post_type` values alone do not cover this taxonomy. A future implementation needs a reviewed structured intent field or safe classification pipeline. Do not silently overload existing post types or topic foreign keys.

### Separate user signals

- Topic interest: what the person chooses to explore.
- Topic capability: a task-relevant estimate derived primarily from verified outcomes in domain-specific tasks, with explicit provenance and repeatable automated scoring. Independent task review may be used as supporting evidence or for audits, but routine human review is not required to produce the estimate. Interest, clicks, reaction volume, follower counts and self-declaration alone are invalid substitutes. Trusted server-side ingestion must verify task identity, version, rubric, outcome and integrity metadata; a provenance label by itself is not proof. Capability is not a universal expertise badge or a truth score. Missing evidence stays neutral so cold-start contributors are not filtered out.
- Intent affinity: which forms of contribution the person voluntarily tends to choose.
- Challenge preference: the level of stretch the person chooses or demonstrates they can handle.
- Session goal: a directly selected goal for the current session.
- Routine fit: match to a routine window the person explicitly configures.
- Social relevance: explicit follow/circle relationships and reciprocal interactions, not inferred intimacy.

### Separate post signals

- Structured intent.
- Difficulty.
- Independently assessed usefulness/quality, passed with `blinded_usefulness_review` provenance and a positive review count. The scorer validates the declaration shape; server-side ingestion must verify the actual review process. Raw popularity/reaction counts are not quality evidence.
- Freshness.
- Unresolved need (for example, a question still lacking a useful answer).
- Novelty/discovery value.
- Explicit social/circle relevance.

### Automated capability assessment protocol (design; not yet implemented)

Human review is not a routine requirement for capability scoring. The intended production path is an automated assessment service based on verified, task-specific outcomes. The service must estimate a narrow competency (for example, debugging a particular class of issue), not declare a person a universal expert.

1. **Versioned task bank.** Each task declares its domain, competency, difficulty, allowed resources, task variant, expected output, rubric version and outcome verifier. Use varied task formats and randomized or seeded variants to reduce answer-sharing and memorization. Do not silently change a task or rubric while retaining the same version.
2. **Verifiable outcome.** Prefer deterministic checks where the domain supports them: unit/integration tests, reproducible calculations, schema validation, executable outputs, known-answer checks or externally verifiable completion. For open-ended work, use a structured rubric with explicit dimensions and reference exemplars. A model grader may assist, but it must be calibrated against held-out benchmark cases and an independently audited sample; a model's unsupported confidence is not ground truth.
3. **Evidence record.** Persist only the minimum server-side evidence needed: account ID, task/variant/rubric versions, attempt nonce, timestamps, outcome vector, verifier/grader version, integrity result and a reference to the relevant artifact. Never put task history, raw capability vectors or scoring corpora on the user's device. Do not infer capability from passive surveillance, contacts, location, emotional state, health or physiological data.
4. **Estimate and uncertainty.** Aggregate repeated, domain-relevant outcomes into a competency-specific estimate with uncertainty and evidence coverage. Sparse history remains neutral with wide uncertainty; absence of evidence is not evidence of poor ability. Avoid a single permanent score. Keep separate estimates for different competencies and refresh them when task/rubric versions or evidence drift.
5. **Integrity and abuse resistance.** Use signed task versions, single-use attempt IDs, replay protection, server-side verification, randomized variants, rate limits, duplicate-artifact checks and anomaly review. Treat these as integrity safeguards, not as proof of cheating; allow correction and appeal. Do not use keystroke, camera, microphone or biometric surveillance.
6. **Calibration before use.** Build held-out, representative benchmark sets and evaluate correctness/error, calibration of uncertainty, test-retest reliability, robustness across task variants, rubric disagreement, drift, gaming resistance, cold-start coverage and unequal error/exposure. Pre-register acceptance thresholds after a baseline is measured; no arbitrary numeric threshold or coefficient is selected in this document.
7. **Product safeguards.** Keep estimates private by default and describe exactly which competency and evidence they represent. Do not publish a badge, deny participation, punish an account or make consequential decisions from an unvalidated score. Use mature, calibrated evidence only as one bounded matching signal after opt-in. Provide evidence inspection, correction, deletion, opt-out and a challenge path. Human review may be used for appeals, edge cases and sampled quality audits, but not as a per-user prerequisite.

Until the automated system passes the calibration, privacy, fairness and abuse gates, missing capability remains neutral and capability is excluded from live ranking. The current `human-contribution-v1` function is only a pure experimental candidate scorer; it does not implement task delivery, grading, evidence storage, calibration, integrity detection or capability-model training.


### Uncalibrated comparison coefficients (not production policy)

| Component | Experimental weight |
|---|---:|
| Content quality | 0.15 |
| Topic interest | 0.15 |
| Topic capability | 0.15 |
| Intent fit | 0.15 |
| Challenge-skill fit | 0.15 |
| Unresolved need | 0.10 |
| Freshness | 0.05 |
| Novelty | 0.05 |
| User-selected routine fit | 0.025 |
| Social relevance | 0.025 |
| **Total** | **1.00** |

These coefficients are placeholders for comparative experiments only. They are not research-derived constants and are not approved live ranking weights. The current experimental quality input declares blinded-usefulness-review provenance, while capability accepts task-evidence provenance. Those are data-contract checks only: the scorer cannot prove the review was genuinely blinded, the task outcome valid, or the source uncontaminated by popularity. A production evaluator should support independently verifiable automated task outcomes and preserve evidence provenance; it must not require a human reviewer for every assessment. Audit ingestion, rubric versioning and task integrity separately.

The challenge-fit prototype uses only an explicit `userSelectedChallengePreference`; it does not infer challenge tolerance from emotion or physiology. Missing capability/evidence keeps both capability and challenge-fit neutral at 0.5. The scorer does not allocate feed exposure or set exploration quotas; these belong to a separate authorization-aware allocator. When task evidence exists, the prototype targets difficulty slightly above demonstrated capability:

```text
targetDifficulty = clamp(topicCapability + 0.05 + challengePreference * 0.25)
challengeFit = clamp(1 - abs(candidateDifficulty - targetDifficulty) / 0.65)
```

This should be replaced or calibrated using verifiable task completion and outcome quality, rubric agreement, repeatability across task variants, calibration error and explicit user feedback about task difficulty. Do not infer fatigue, emotion, health or physiology. Human review can audit samples and handle appeals, but it is not a prerequisite for each capability score.

When long-term personalization is off, the scorer does not read stored interest, capability, intent-affinity, challenge-preference or routine-fit inputs; it uses neutral values. Unit tests use throwing getters to verify this read barrier. This pure function cannot enforce server-side opt-out, query exclusion, deletion or logging policy; those controls must be enforced by the service before reading profile signals. A user-selected session goal may still be honored because it is a current explicit request. Routine fit is used only from an explicit user setting and is neutral when personalization is off.

## 3. Habit and voluntary continuity

Habit support must help users resume valuable work, not manufacture compulsive use.

Permitted future signals, subject to explicit controls:
- User-configured preferred activity windows.
- Repeated voluntary participation in a topic or contribution type.
- Ongoing discussions the user chose to follow.
- Unanswered questions or tasks the user saved.
- Replies or evidence requested by another participant.
- User-selected reminders and notification preferences.

Do not infer or collect hunger, happiness, anger, depression, consciousness, fatigue, health, or physiological state. Do not use camera, microphone, location, keystrokes or passive sensors to guess readiness. Do not hardcode a supposed 40% habit coefficient: study estimates from particular settings are not a universal individual constant.

The existing `habits` feature is a private/local habit and routine authoring feature with gated shared publication. It is not authorization to collect passive behavioural telemetry or publish user habit records.

A useful return loop is: a user-chosen cue or notification -> relevant unfinished intellectual task -> meaningful contribution -> useful feedback or progress -> optional continuation. Streaks and time-spent rewards must not become the optimization target.

## 4. Ranking and distribution contract

A future candidate-generation and ranking service should run only after server-side visibility, blocking, moderation, authorship, circle membership and account-isolation checks. High relevance must never bypass content authorization.

The conceptual objective is expected mutual contribution value, not click probability:

```text
expected value =
  probability of a meaningful contribution
  * estimated value of that contribution to the community
  * user-goal / challenge fit
```

Then apply quality, topic relevance, freshness, diversity, discovery and integrity constraints. A person may be shown a post because they can answer it accurately, solve a problem, add useful experience or engage in a high-quality disagreement. A user must not be trapped in an agreement bubble; strong opposing perspectives should be available when relevant, but not forced when a post needs a precise technical answer.

Downvotes are not disinterest. A lack of reaction is not proof of dislike, low expertise or low value. Any interest model must use qualified, privacy-approved exposures and explicit hide/show-less controls, with opt-out and deletion enforced server-side.

## 5. Experiment and evaluation plan

Start with automated CI tests over synthetic, adversarially varied fixtures that exercise server-side functions, then proceed only to privacy-reviewed connected staging and read-only server-side shadow evaluation. CI fixtures are not a client-side/offline runtime and must not be shipped in the mobile bundle. Do not dual-write production vote tables for shadow scoring.

Required experiment dimensions:
- Sparse, dense and highly imbalanced same-side/cross-side voting.
- New and established contributors; niche and mainstream topics.
- New authors, cold-start users, opted-out users and missing position snapshots.
- Coordinated brigading, Sybil clusters, repeated vote revisions and stale requests.
- A valid minority criticism rejected by its own side.
- An irrelevant comment accepted by a large group.
- An opposing voter upvoting an argument without changing their original post position.
- Users changing their post reaction after a comment or vote was created.
- Post intents with no available expert, no answer, and multiple valid intents.
- Users with no activity history and users changing session goals.
- Topic fairness, creator exposure, accessibility, opt-out, deletion and retention.
- Full end-to-end latency, failure injection and concurrent server-side writes.

Primary success measures:
- Independently reviewed answer correctness and completeness.
- Useful question-resolution rate.
- Correction and retraction quality.
- Quality-adjusted cross-perspective interaction.
- Useful idea generation and practical outcomes.
- Voluntary return to unfinished discussions.
- User-reported value and agency.
- Topic/creator exposure and unfair suppression.

Clicks, session duration and comment volume are secondary diagnostics, not success criteria.

## 6. Current implementation mismatches and release gates

Verified source inspection on the parent branch found:
- `api-server/src/routes/feed.ts` has source-owned hard-off switches for shared feed reads and live TSRG. Shared reads are disabled because visibility, block, moderation, and two-account authorization controls are incomplete.
- `api-server/src/lib/content-release-gates.ts` keeps shared posts, shared comments and weighted voting disabled.
- `api-server/src/routes/vote-state-v2.ts` now rejects weighted vote-state reads and writes for comment targets with `COMMENT_VOTES_BINARY_ONLY` before calling the SQL RPC. However, migration `0024` still permits `target_type = 'comment'` if a service-role caller reaches the RPC directly. The database-layer contract remains unresolved and the migration has not been changed or applied.
- `feed/CommentThread.tsx` no longer contains the legacy weighted-comment hook or tier dialog. It renders disabled binary up/down placeholders only. The API independently rejects weighted comment targets with `COMMENT_VOTES_BINARY_ONLY`. Replace the placeholders with functional binary voting only after a separate comment-vote API, storage, authorization and immutable snapshot contract exist.
- The current comment route does not return comment voter cohort snapshots. The required author/voter snapshot data, server-owned aggregation, and safe schema have not been implemented.
- Habit server routes and shared publication are gated. There is no approved passive routine-event collection system.
- Existing feed-ranking, interest and personalization modules are unmounted experimental prototypes, not live candidate-generation/ranking services. Any production integration must be server-side.
- The current repository release status explicitly says production release is not approved. Do not flip any hard-off gate, apply Supabase migrations, enable points/stakes, or expose a shared-content fallback until the documented security and data-authorization gates pass.

## 7. Proposed vote-storage contract (design only; no SQL migration)

Source inspection found that migration `0024_versioned_two_step_weighted_reactions.sql` currently accepts both `post` and `comment` as targets and stores a direction plus tier in the shared `public.reactions` table. The API's `vote-state-v2` route and `feed/CommentThread.tsx` therefore permit weighted comment votes, which conflicts with this product contract.

Do not fix this by merely hiding the tier picker: the backend would still accept weighted comment writes. Do not alter or deploy the existing migration chain without reconciling the real Supabase migration history and schema.

The preferred target design to review is:

### Weighted post reaction state

Keep the existing post-level concept: one current explicit position per user/post, consisting of agree/disagree (mapped to the app's upvote/downvote direction) plus Mouth/Lunch/House/Life. Preserve the existing safe two-step remove-then-select and revision/idempotency semantics until a reviewed replacement is proven. The weighted endpoint now rejects `target_type = 'comment'`; the SQL RPC in migration `0024` still accepts it and needs a reviewed, staged database-layer correction after schema/history reconciliation.

### Binary comment vote state

Use a distinct server-owned comment vote contract with only `upvote` or `downvote`, and explicit removal. One current row per `(comment_id, voter_id)`; server derives the voter from verified Supabase Auth. Use a revision and unique operation ID or equivalent CAS protocol to handle retries, stale tabs and concurrent changes. A user's own comment vote must be rejected. No tier field is part of the comment vote itself.

### Immutable cohort snapshots

At comment creation, the server records only the author's current explicit position on that parent post. At comment vote time, it records the voter's current explicit position on the same parent post. The voter's own selected tier and tier provenance may be copied into a separate, access-controlled sensitivity snapshot, but that tier is not part of the comment vote and never changes its unit weight. Legacy/default tier provenance is excluded only from the optional voter-commitment sensitivity view; it does not invalidate a raw position-based cohort classification.

A candidate schema could add an `author_parent_position` snapshot to `comments` and store `voter_parent_position`, plus optional `voter_parent_tier` and `voter_parent_tier_source`, alongside each current `comment_votes` row. Raw channel classification requires both positions; it does not require a tier. The optional tier may be null or have non-explicit provenance and is used only in a separate server-side sensitivity view. If its source is `explicit_choice`, its tier must be non-null and valid. Every snapshot must be derived by the server from the current parent-post reaction while holding appropriate row locks/transaction consistency; clients must not submit a claimed cohort. Historical snapshots must not be silently recomputed when a user changes their post reaction. If an append-only event ledger is required for audit, it must be designed with retention/deletion and privacy requirements before migration.

The new binary comment vote table, snapshots, RPC, RLS/grants, indexes, triggers and data reconciliation need:
- An additive, reviewed migration on an isolated staging database with the actual Supabase schema and migration history.
- A compatibility/retirement plan for old comment reaction rows and the current generic weighted-vote RPC.
- Server-only read/write permissions and explicit account/parent-comment authorization; never trust service-role calls without authorization.
- Tests for two-account isolation, self-vote rejection, deleted comments, post deletion, operation replay, revision conflict, concurrent vote changes, comment creation/voting racing with post reaction updates, missing/legacy post snapshots, export/deletion and rollback.
- No direct browser grant to the new tables and no public voter/cohort identities or vote aggregates until a separate disclosure policy is approved.

This schema is a proposal only. No migration file has been created or applied in this branch.

## 8. Proposed simulated engineering review

Before any production wiring, run separate reviews with explicit deliverables:

- **Social ranking reviewer:** challenge cold start, popularity domination, topic/creator concentration, opposing-view discovery and feedback loops.
- **Statistical reviewer:** inspect cohort normalization, effective sample size, priors, calibration and false confidence.
- **Behavioral-science reviewer:** challenge habit and motivation assumptions; ensure autonomy and task-fit are measured rather than inferred from emotion or physiology.
- **Distributed-systems reviewer:** test snapshot consistency, CAS/version semantics, retries, concurrent writers, idempotency and cursor stability.
- **Database/security reviewer:** inspect Supabase RLS, service-role authorization, migration history, identity mapping, deletion and data retention.
- **Reliability/QA reviewer:** produce reproducible adversarial test cases, regression coverage, failure-injection and release evidence.
- **Product/UX reviewer:** ensure simple post reactions, binary comment voting and familiar nested threads remain understandable.

These are simulated review roles, not actual employees or endorsements by Meta, Google, X or other companies. Each review must deliver findings, severity, reproduction steps, a recommended fix and an acceptance test. Independent human engineers should review high-risk database/security work before release.

## 9. Implementation sequence

1. Add and run unit/property tests for the two isolated scorers.
2. Review the formulas and experiment coefficients with independent engineers and behavioral-science reviewers.
3. Define a versioned, server-owned vote and snapshot schema; reconcile comment binary voting with the existing weighted-vote RPC without unsafe migration or dual writes.
4. Complete post visibility, blocks, moderation, ownership and two-account authorization before any shared feed read.
5. Implement a consented, minimal user-preference profile and structured post intent, with server-enforced opt-out/export/deletion and no sensitive-state inference.
6. Build a server-side candidate matcher and controlled CI/staging evaluation harness; measure quality, fairness, latency and privacy.
7. Add isolated staging integration, concurrency and fault-injection tests.
8. Only after accepted evidence, run privacy-reviewed read-only shadow comparison and separately approve a gradual, reversible live rollout.

**Release rule:** CI tests passing is not production approval. No feature is live until the schema, server authorization, privacy/retention, end-to-end behavior, monitoring and rollback have all been independently verified.
