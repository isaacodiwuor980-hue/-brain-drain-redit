> **Historical design snapshot (December 2026).** Current implementation and release status are recorded in `PROGRESS.md` and `docs/PRIMARY_STAGING_RELEASE_GAP_2026-12-13.md`. Live TSRG, shared feed and Brain collaboration remain release-gated. This document is not deployment approval or authorization to apply a proposal migration.

# TSRG production architecture and release gates

**Status: design contract only. Live TSRG and shared-feed reads remain source-gated off.**  
**Date:** 10 December 2026  
**Scope:** original-post weighted commitments, binary comment voting, server-authoritative feed ranking, 70/15/10/5 allocation, fairness and abuse resistance.

This document records the design constraints that must be satisfied before TSRG can serve live users. It does not authorize a migration, feature activation or deployment. The independent StudyArena review on 10 December 2026 agreed with the key gap assessment: the conceptual scoring can be tested in isolation, but authorization, global pagination and the online allocator are not complete.

## 1. Current implementation boundary

The repository currently contains:

- A server-side weighted-agreement arithmetic helper. It validates unique voter IDs, applies the product tiers Mouth = 0, Lunch = 1/3, House = 2/3 and Life = 1, and calculates a Wilson-style lower-bound ranking heuristic.
- A deterministic `rankLiveTsrgWindow` prototype. It ranks one bounded, server-fetched candidate window and applies fixed recency/topic terms, neutral engagement, ambiguity damping and supplied brigade/ring damping values.
- An offline-only V4/V5 70/15/10/5 allocator. V5 adjusts short-page discovery allocation; it is not connected to the live feed endpoint.
- A separate binary comment-vote route/schema proposal. Weighted comment-vote requests are rejected at the application boundary; the current staging SQL writer still accepts comment targets.
- Source-owned release gates for shared posts, weighted votes, binary comment votes, Circles, following and live TSRG. All remain false.

The live feed route is still disabled before shared-post candidate reads. Staging inspection found no verified post visibility/audience field, no post-to-Circle association, no bilateral block table and no moderation decision model. The API uses a service-role Supabase client, which bypasses ordinary RLS enforcement. A chronological fallback is not a safe substitute for authorization: it would still read the same unfiltered shared records.

## 2. Product semantics: keep three concepts separate

### Original-post commitment

The four tiers express the strength of a user's stated position on an original post:

| Tier | Weight |
|---|---:|
| Mouth | 0 |
| Lunch | 1/3 |
| House | 2/3 |
| Life | 1 |

A tier is a self-declared commitment signal. It is not money, an economic stake, a count of independent trials, an expert credential or evidence that the claim is true. A Life reaction must not be described as three independent Lunch votes. Mouth remains a valid reaction for raw reception/participation statistics but contributes zero commitment mass.

### Comment reception

Comments use a separate binary stance: upvote, downvote or remove. No tier selector, commitment weight, post-level vote mass or Wilson score is applied to comments. A direction change follows remove-first semantics. A comment's popularity does not become evidence for the truth of its parent post.

### Ranking and factual verification

TSRG orders eligible content. It does not verify facts. Factual review, moderation, expert qualification and task-specific capability assessment are separate systems with separate evidence and appeal requirements. UI labels such as “confidence”, “truth score” or “verified expertise” must not be derived from the weighted agreement output.

## 3. Weighted agreement and the Wilson-style heuristic

The current helper computes a weighted positive share:

`p_w = positiveWeight / (positiveWeight + negativeWeight)`

and uses total dampened weighted mass as the input to a Wilson-style lower-bound formula. The code deliberately calls this a heuristic and says fractional evidence mass is a ranking convention, not a statistical sample count.

That caveat is essential. A classical Wilson interval assumes Bernoulli observations with a well-defined sample size. Self-selected fractional commitment weights, correlated voters and coordinated groups do not satisfy those assumptions. Treat the v1 output as a weighted support/stance signal only: it is not independent content-quality evidence, domain expertise, or a truth estimate. Those inputs must remain separate until independently sourced evidence is available. Therefore:

1. Do not label the output a “95% confidence interval”, “probability of truth” or calibrated statistical confidence.
2. Do not tell users that a higher tier creates multiple independent votes.
3. Do not let a client submit its own trust multiplier. Any dampening input must be computed in a trusted server pipeline from separately validated evidence, versioned and auditable.
4. Keep the current helper isolated and disabled until its ranking behavior is evaluated against alternative shrinkage functions on reviewed data.
5. Compare at least three offline alternatives: the current total-weight heuristic; a prior-based shrinkage score with a documented cold-start policy; and a weighted-mean score using a conservative effective sample size such as Kish's `(sum(w)^2 / sum(w^2))`. The effective-sample-size alternative is still only a heuristic when votes are correlated or self-selected; it does not restore the assumptions of a true confidence interval.
6. Test all-positive, all-negative, no-vote, Mouth-only, one-Life, many-Lunch, mixed-tier, duplicate-voter, dual-direction and coordinated-cluster cases. Verify monotonicity properties, cold-start behavior and sensitivity to one high-weight voter.
7. Calibrate ranking utility against independently reviewed outcomes and corrections. Passing arithmetic tests is not empirical validation.

No formula should be selected because it looks statistically familiar. The score is an ordering feature that needs measured behavior, not a claim about truth.

## 4. Authorization must precede ranking

The required order is:

1. Verify the caller's Supabase Auth session and canonical UUID.
2. Resolve account standing, deletion state and any restriction.
3. Resolve the candidate's current audience/visibility.
4. For Circle-scoped posts, verify a current, active membership relationship.
5. Apply both directions of blocking: viewer blocks author and author blocks viewer.
6. Apply moderation, removal, limited-distribution and parent-content status.
7. Only then load permitted reaction aggregates, apply ranking and allocate buckets.
8. Materialize or read a feed snapshot.
9. Re-check current authorization when serving every snapshot page.
10. Return only content and ordinary presentation fields; do not return voter identities, trust factors, hidden moderation state, cohort membership or internal ranking values.

A missing/NULL visibility value, missing required Circle association, unknown membership or unavailable moderation state must fail closed. Do not rank first and filter later. Ranking private or blocked content before filtering can leak its existence through result counts, timing, bucket underfill or cursor behavior.

### Service-role constraint

The Supabase service role bypasses ordinary RLS. RLS policies alone cannot protect a route that reads through a service-role client.

Preferred path for user-scoped reads/writes: use a request-scoped Supabase client carrying the verified user's JWT so the database evaluates RLS as that user.

Where a privileged server operation is unavoidable, expose a narrow database operation with explicit authorization predicates, narrow grants and fixed search path. The viewer identity must come from a verified server authentication context, not a caller-supplied body/query/header field. Passing a client-chosen `viewer_id` to a service-role RPC is not authorization. Treat each privileged route/RPC as a separate security boundary and test it with two real Supabase Auth accounts.

### Idempotency and revocation

For vote mutations, scope an idempotency key to the authenticated user and operation/route, persist a request hash and result receipt, and enforce uniqueness transactionally. Same key/same request returns the original result; same key/different request returns conflict.

**Re-check authorization before replaying a receipt.** A previous successful request must not reveal content or a stored response after a user is blocked, removed from a Circle, suspended or the content is deleted. A receipt is a replay-safety mechanism, not an access token. Keep receipt retention and deletion semantics explicit and test account/content erasure.

## 5. Stable feed snapshots and pagination

A live ranking score changes as votes, moderation, blocks and new posts arrive. A cursor over a changing score cannot guarantee stable scrolling.

Proposed architecture (heuristic implementation choice; test before selection):

- Build a server-owned feed snapshot for a bounded epoch or request window. Store snapshot ID, viewer ID, scorer version, allocator version, deterministic seed, creation time and expiry.
- Materialize ordered snapshot items with position, post ID, bucket and a fixed-point ranking key. A stored ordering prevents vote changes from moving a post between pages in the same snapshot.
- Cursor should be opaque, signed and bound to the authenticated viewer, snapshot ID, position and expiry. Reject tampered cursors and cursors belonging to another viewer.
- Use a deterministic total order: fixed-point score descending, deterministic seeded tie-break, then stable post ID. Do not depend on JavaScript floating-point equality for cross-instance ordering.
- On every page, re-check current visibility, membership, blocks, account standing and moderation. If a snapshot item is no longer authorized, omit it and continue advancing the cursor without exposing its identity or a “dropped private posts” count.
- Define expiry explicitly. An expired snapshot should return a typed restart signal; it must not silently continue with a different ordering.
- Bound snapshot size and retention, index by viewer/snapshot/position, and measure storage cost. Keep a clear policy for the viewer's own newly created posts (small authorized overlay or next-epoch visibility).
- Keep the current chronological cursor behavior distinct from ranked snapshot pagination. Do not describe one as a global ranked cursor.

## 6. 70/15/10/5 allocation

The target mix is 70% Top, 15% Rising, 10% Fairness and 5% Discovery. These percentages are a product allocation target, not a statistical law and not a guarantee that each small response page will match the exact ratios.

Allocate over a stable window, not independently on every short page. For example, an 80-slot snapshot has a nominal target of 56/12/8/4. Smaller windows require deterministic rounding; document the chosen rule and do not claim exact percentages when the window is too small.

Each pool must have a clear eligibility definition:

- **Top:** permitted posts with the reviewed, current quality/ranking signals.
- **Rising:** eligible posts showing early positive movement with minimum exposure and age limits; it must not simply duplicate Top.
- **Fairness:** eligible posts whose measured exposure is below a defined, non-sensitive opportunity baseline.
- **Discovery:** eligible posts outside the viewer's common interest set, with privacy/opt-out respected and a separate safety/quality floor.

Deduplicate by canonical post ID across buckets. A post must not appear twice in one snapshot. Define deterministic bucket precedence and return any unused quota to the allocation calculation rather than duplicating candidates.

When a pool is scarce, redistribute only among remaining eligible pools using a documented deterministic rule. Track requested quota, filled quota and underfill per bucket internally. Never fill a shortfall with unauthorized, blocked, moderated or below-floor content merely to make the page look full. A page can underfill when no eligible content exists.

The current V4/V5 helper remains offline. It must not be described as the live 70/15/10/5 feed.

## 7. Exposure-qualified fairness

Fairness must measure exposure opportunity, not merely the number of posts or votes. A row returned by the API is not proof that a human saw it.

Before using exposure in ranking:

- Define an impression event (for example, minimum visible viewport and dwell threshold); these thresholds are heuristic and require usability testing.
- Deduplicate repeated events for the same viewer/post within a bounded window and cap refresh-generated events.
- Keep raw viewer-level impression events private, use bounded retention, and expose only aggregated metrics to the ranking service.
- Do not expose cohort membership, per-author exposure deficits or internal fairness scores to clients.
- Prefer non-sensitive product cohorts such as new/low-exposure creators or topic-level opportunity, with minimum cohort sizes and suppression of small cells. Do not infer protected or sensitive attributes.
- Cap per-author candidate supply and exposure so one author cannot flood the eligible pool and manufacture a fairness deficit.
- Monitor actual rendered exposure separately from “served” rows. If render telemetry is unavailable, report the metric as served impressions and do not call it a proven exposure/fairness guarantee.
- Ensure personalization-off and data deletion are respected by impression collection and derived aggregates.

An underexposure formula, deficit threshold, impression dwell period and target ratio are heuristic parameters. They must be evaluated before becoming production policy.

## 8. Anti-brigading and Sybil resistance

No single IP/device/account-age threshold proves a coordinated group. Treat abuse signals as defense-in-depth:

- Enforce one active weighted post stance per authenticated user/post and one binary comment stance per authenticated user/comment.
- Apply rate limits, idempotency and server-derived account eligibility. Do not trust client-supplied trust, device or score values.
- Detect suspicious bursts and repeated co-voting patterns using privacy-reviewed, short-retention aggregates. IP/device clustering can create false positives and may be evaded; it is a signal, not proof.
- Apply reversible, versioned dampening with reason codes and audit trails. Do not silently delete votes or permanently label users from a heuristic.
- Keep an appeal/review path for consequential restrictions. Moderation actions must use a real decision record; a brigade score is not a moderation decision.
- Test legitimate synchronized communities as false-positive cases, not only synthetic attackers.
- Treat paid/commitment tiers as intensity-of-expression only. Do not assume that a higher tier prevents Sybil behavior or buys trust.

## 9. Minimum acceptance gates

| Gate | Required evidence |
|---|---|
| Schema | Verified visibility/audience, Circle relation, active membership, bilateral blocks, account restrictions and moderation/deletion state on the actual target DB |
| Authorization | Golden two-account matrix for public/private/Circle/blocked/removed content; zero unauthorized result leakage in API and RPC paths |
| Snapshot | Multi-page scroll while new posts, votes, blocks and moderation changes occur; no duplicates/skips within a snapshot; foreign/tampered cursor rejected |
| Allocation | Deterministic fixtures with abundant, scarce and empty pools; exact per-window accounting, no duplicate IDs, explicit underfill telemetry |
| Ranking | Cold-start, all-up/down, mixed tiers, single high-weight voter, duplicated voters, dampening, time decay and independent reviewed-label calibration |
| Fairness | Exposure event validation, refresh/dwell attack tests, per-author caps, privacy/opt-out and small-cell suppression |
| Abuse | Seeded coordinated groups plus legitimate coordinated communities; reversible action, audit and appeal behavior |
| Idempotency | Concurrent same-key requests produce one mutation; key reuse with different payload conflicts; authorization rechecked before replay |
| Operations | P95 latency, query plans, snapshot freshness, retention cost, monitoring, alerting and rollback tested at expected peak load |
| Recovery | Encrypted backup and successful isolated restore, including migration ledger, grants, functions and Storage object bytes |

No single synthetic CI run substitutes for connected Supabase Auth/PostgREST/RPC testing. No migration should be applied to primary until its project identity, ordered ledger, live function definitions, policies/grants, writers, backup and restore have been reconciled.

## 10. Phased implementation sequence

1. **Schema and authorization first.** Reconcile actual primary/staging catalog and ledgers. Design the visibility, Circle, block, moderation and deletion model. Implement the authorization predicate and test it independently before candidate retrieval. Keep shared feed off.
2. **Vote contract and idempotency.** Narrow weighted post vote SQL to posts only; create separate binary comment voting; validate uniqueness, revision/CAS, receipt replay and current authorization. Preserve historical rows; do not rewrite old commitment choices.
3. **Snapshot service.** Build a server-owned, user-bound snapshot and signed cursor. Re-check current authorization on every page. Keep chronological fallback separately gated; never fall back to unfiltered service-role reads.
4. **Offline allocator and ranking comparison.** Evaluate bucket definitions, scarcity, ranking functions and deterministic ordering on fixed corpora. Compare Wilson-style shrinkage with alternatives; validate against independent labels and adversarial fixtures.
5. **Fairness and exposure.** Add privacy-reviewed impression collection and evaluate whether it measures actual opportunity. Add cohort safety, author caps and opt-out/erasure.
6. **Shadow and staged rollout.** Shadow-rank authorized candidates without changing user-visible order. Compare latency, ordering, diversity, underfill, exposure and abuse metrics. Roll out one bucket at a time with source-level and server/database kill switches.
7. **Production approval.** Require a full backup/restore, two-account connected acceptance, rollback drill, current security review and explicit release approval.

## 11. Current decision

- The live feed stays disabled.
- The 70/15/10/5 allocator remains offline-only.
- The weighted-agreement lower bound remains a ranking heuristic, not calibrated confidence.
- Weighted comment votes remain forbidden; the separate binary path stays disabled until its database contract is deployed and tested.
- No visibility, block, Circle, moderation or vote migration is authorized by this design document.

**Production status: NOT READY.** The next critical dependency is verified primary database access and recovery evidence, followed by the content-authorization schema and two-account acceptance tests.
