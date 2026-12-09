# TSRG synthetic CI evaluation reference — 9 December 2026

> **Runtime direction update:** This file is retained only as a record of experimental hypotheses and synthetic evaluation cases. It does not describe or authorize an offline TSRG product, a phone-side scoring engine, or local storage of TSRG datasets. Synthetic fixtures may run in CI and isolated backend tests; all production scoring, ranking, and matching must execute server-side. See [TSRG online runtime architecture](TSRG_ONLINE_RUNTIME_ARCHITECTURE_2026-12-09.md) for the active direction.

**Status: reference protocol only. No event collection, feed ordering, exposure allocation, user scoring, or live vote aggregation is enabled by this document.**

## 1. Decision boundary

This plan evaluates the existing product hypothesis without changing the product:
- Original posts retain upvote/downvote plus weighted commitment tiers: Mouth = 0, Lunch = 1/3, House = 2/3, Life = 1.
- Comments and replies remain Reddit-style nested binary upvote/downvote only.
- Four cohort reception channels remain separate descriptive signals: same-side up/down and cross-side up/down.
- Matching aims to connect people with useful work: accuracy, problem solving, substantive debate, idea generation and experience exchange.
- Success means better independently judged usefulness and real problem resolution, without suppressing legitimate minority contributions or removing user agency.

No raw click-through, watch time, session length, return rate, streak, rage response, notification response or vote volume is an optimization target. No reception channel is a truth, expertise, civility, abuse or author-reputation label.

## 2. Freeze a neutral baseline first

For the comment-reception baseline, each valid binary comment vote contributes exactly one to one of the four raw channels when both immutable positions are known. Mouth and legacy-default tier records are not excluded from the raw counts; missing positions remain unclassified. Duplicate active voters and self-votes are excluded.

The separate voter-commitment sensitivity view may be reported beside the raw matrix. It uses only the voter's own explicit parent-post tier. It must not replace the raw counts, contribute to comment vote totals, or affect ordering, visibility, moderation or author reputation.

For human-contribution matching, compare the experimental scorer against:
1. A neutral chronological/freshness baseline over the same eligible candidate pool.
2. A non-personalized relevance baseline using only the user's current explicit session goal, if supplied.
3. The personalized candidate scorer with its components ablated one at a time.

Keep the candidate pool, eligibility rules, visibility rules, and evaluation sample identical across comparisons. Never compare a personalized ranking against a different or easier candidate pool.

## 3. Ground-truth and outcome labels

Do not use reaction count as quality ground truth. Create an independently reviewed, blinded assessment sample:
- Reviewers should not see voter cohorts, weighted tiers, author popularity, candidate ranking, or treatment assignment.
- Assess whether a contribution is correct where correctness is assessable, useful for the stated task, relevant to the question, well-supported, and constructive enough to advance the exchange.
- For problem-solving, separately record whether the underlying task was resolved and whether the proposed solution was usable. An accepted solution is evidence, not universal proof.
- For debate, assess whether it exposes assumptions, provides reasons/evidence, or clarifies a genuine disagreement. Agreement is not required for usefulness.
- For experience exchange, assess relevance and transferability while distinguishing direct experience from independently verified claims.
- Preserve disagreement among reviewers; report reviewer agreement and adjudication method rather than silently turning subjective ratings into fact.

Keep training, calibration and final evaluation samples separated by post/thread and, where feasible, by time. Avoid placing comments from the same thread in both train and held-out evaluation sets.

## 4. Metrics

### Independent usefulness
Report blinded-review score distributions, pairwise preference accuracy, rank correlation, and NDCG against reviewer judgments where the evaluation design supports them. Report results by intent and topic. Do not describe a normalized scorer output as a probability.

### Resolution
Report the share of eligible tasks that reach a reviewer-verified resolution, accepted/usable solution, or clearly documented next step. Also report reopened, contradicted, or unresolved outcomes. Treat time-to-resolution as descriptive service context only, not as a feed objective.

### Calibration
The current matching score and comment-cohort values are ranking heuristics, not probabilities. Do not compute a Brier score or call them calibrated confidence. If a future model explicitly outputs a probability, pre-register the target event, calibration method and held-out reliability analysis before using probability-calibration metrics.

### Minority and creator exposure
Compare exposure against eligible opportunity, not raw counts. Measure which eligible posts/creators were actually available to each candidate slot, how often they were shown, and whether the ranking changed that opportunity. Stratify only on explicit, purpose-limited contextual positions when privacy approval exists. Report results for newcomer and low-history creators separately from established creators. Do not infer ideology or permanently label a user by a one-post position.

### Cold start and agency
Verify that missing interest/capability does not become a negative signal. New users should remain eligible through the same neutral baseline and candidate-quality rules. With personalization disabled, server-side collection and feature reads must stop; hiding personalized UI alone is not an opt-out. A chosen session goal must be editable and must not silently become a persistent inferred profile.

### Diversity and concentration
Report topic and creator concentration, duplicate exposure and long-tail opportunity against the available candidate supply. A best-effort topic cap or exploration share is a test variable, not a universal threshold or production quota.

### Manipulation and cohort robustness
Simulate duplicate accounts, coordinated voting bursts, brigading, position-switching, reciprocal voting, one-user-many-sessions, and highly correlated voter groups. Treat signals such as timing clusters as diagnostics only until false-positive and appeal behavior are studied. Do not automatically discard new or low-volume accounts or assign suspicion scores from cohort reception alone.

## 5. Privacy and security constraints

- Inputs must be authorized and server-derived; never accept caller-supplied voter IDs, parent-post snapshots, cohort labels or capability evidence.
- Keep stance snapshots access-controlled; never expose per-user position history or voter identities through ordinary comment reads.
- Suppress small aggregate cells based on a documented re-identification assessment; do not invent a sample-size threshold in code.
- Define retention, deletion and opt-out behavior before collecting production snapshots.
- Verify service-role bypass of RLS, function grants, API authorization, blocks, moderation and cross-account visibility in isolated staging.
- Use no passive sensor, mood, fatigue, hunger, anger, health, consciousness or physiological inference.

## 6. Experimental protocol and stop conditions

Before examining treatment outcomes, record the hypotheses, eligible population, exclusions, comparison arms, outcomes, analysis method, privacy controls and decision owners. Preserve a neutral control and log scores read-only; no dual write to production vote/feed tables.

Stop and return to offline work when any of the following occurs:
- A client can forge identity, position, tier or snapshot.
- A service-role query bypasses a visibility, block or moderation rule.
- Opt-out still reads stored personalization or emits new personal signals.
- A cohort cell can reveal an individual's position.
- A minority/newcomer subgroup loses eligible exposure without an independently justified usefulness benefit.
- Coordinated accounts can dominate a cohort estimate or cause unstable ranking.
- A ranking difference cannot be reproduced from immutable inputs.
- An outcome metric rewards clicks, time spent, anger or return frequency instead of usefulness/resolution.

No fixed multiplier, 55:45 blend, minimum sample count, exploration percentage, topic cap or score weight is approved by this protocol. Those values require observed data, a pre-registered experiment and a separate product/release decision.

## 7. Required evidence before any live ranking influence

1. A frozen neutral baseline and held-out blinded-review dataset.
2. Independent evaluation by contribution intent and topic.
3. Exposure opportunity and newcomer/minority analyses.
4. Cold-start and server-enforced opt-out proof.
5. Synthetic and staging manipulation tests.
6. A privacy review for snapshots and small cohort reporting.
7. An isolated read-only shadow report showing what would change, with no ranking/write impact.
8. A separately approved rollout/rollback plan with a neutral control.

**Current decision:** all scores remain offline-only. The four comment reception channels are descriptive. No new coefficient or ranking influence is approved.
