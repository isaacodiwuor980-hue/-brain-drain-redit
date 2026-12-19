> **Historical design snapshot (December 2026).** Current implementation and release status are recorded in `PROGRESS.md`, `docs/TSRG_PARALLEL_QA_AUDIT_2026-12-16.md` and the dated `FEED_GAP_ANALYSIS_2026-12-19.md` snapshot. Live TSRG, shared feed and Brain collaboration remain release-gated. This document is not deployment approval or authorization to apply a proposal migration.

# TSRG feed gap analysis

Status: **not implemented end-to-end and not production-ready**. The intended TSRG runtime is online and server-authoritative; no TSRG scoring engine or ranking dataset should run or be stored on phones. The 70/15/10/5 feed composition is a server-side target, not currently integrated. `feed-mix-v4.ts`/`feed-mix-v5.ts` are pure backend/CI evaluation scaffolds, not a production route. This analysis is not authorization to deploy or change the live database. No recommendation policy or score below is a claim that engagement proves factual accuracy or expertise.

## What exists

- The current `GET /api/feed` in `api-server/src/routes/feed.ts` contains a server-side `rankLiveTsrgWindow` prototype, but it only ranks one chronologically fetched cursor window; it is not the complete 70/15/10/5 candidate-generation and ranking engine. Both the shared-feed and live-TSRG source interlocks are hard-false and stop the route before Supabase reads. The legacy Following path expects `user_follows`, whereas read-only staging inspection found `follows`; the separate `following-v2` route is flag-gated and not an approved rollout.
- The legacy `lib/tsrg/feed.ts` client-side Wilson/age sorter and its unused status hook have been removed because the client must not independently re-rank an already fetched feed. `HomeFeed` preserves API order only when the server marks every page as TSRG-ranked; otherwise it uses chronological ordering.
- `lib/tsrg/feed-pipeline.ts` and `feed-ranking.ts` contain pure deterministic scoring/diversity scaffolds used for backend/CI evaluation only. They do not execute in the mobile/web app, do not persist phone-side datasets, do not implement production feed slots, and are not wired to the current server feed. Their diversity function is quadratic and does not guarantee exposure equity.
- `interestFromExposuresV3`, the separate V4 numeric experiment, tiered stake aggregation and Wilson-prior candidate are isolated helpers. They do not authenticate inputs, establish expertise, move points or select live feed candidates. Existing Wilson low-mass behavior and V3/V4 numerical differences are documented in `lib/tsrg/README.md`.
- `TSRG_SYNTHETIC_STRESS_REPORT.md` and `TSRG_ANSWER_KEY_SIMULATION.md` document narrowly scoped synthetic testing. Neither proves real-world feed quality, factual correctness, live scalability or fairness.

## Missing for the 70/15/10/5 design

- **70% Top Truth:** trusted eligible candidates, tag-specific inputs and a reviewed score that does not assert truth from votes; real pagination and soft author/community caps.
- **15% Rising:** a reliable, privacy-reviewed velocity window; distinct staker count, cross-cluster independence and impression limits. No live provenance or deployment has been verified.
- **10% Fairness:** a complete, independently reviewed fair exposure design and defined measurement. Deterministic hashing or a single balanced simulation does not establish equal exposure or OPC guarantees.
- **5% Wildcard:** reliable novel-topic discovery, reviewed bridge evidence, quality threshold calibration, safeguards when candidate pools are small and cold-start behavior. Lexical overlap or community agreement does not establish factual truth.
- Explicit slots, rounding for short pages, deduplication across sections, eligibility, safety/moderation, stable cursors and deterministic tie handling, backfill when a section cannot be filled, and explanations have not been integrated end-to-end.

## Work required before rollout

1. Reconcile the Firebase-to-Supabase identity bridge and legacy schemas with verified account ownership. Do not infer mappings from email. Confirm opt-out and deletion on the server and avoid sensitive-trait inference.
2. Establish validated provenance for qualified impressions, interests, topic tags, votes and independently reviewed expertise. Downvotes are not disinterest; views and self-declarations alone do not grant expertise. Calibration outcomes alone do not prove expertise.
3. Resolve documented scoring edge cases through additive, independently tested alternatives; do not replace legacy scoring silently. Stake pricing and outcomes remain undecided and automatic point losses remain disabled.
4. Implement the design only with explicit scope/rollout approval, as a default-off server-side feature with fail-closed authorized chronological fallback. Realistic read-only shadow comparisons require privacy-safe aggregate instrumentation and no second writes.
5. Evaluate synthetic and independently labeled cases, bias and exposure across groups/topics, adversarial attempts, user satisfaction and accessibility, p95/p99 end-to-end latency, concurrency, identity and RLS with approved isolated test users. Establish reviewed targets, monitoring and rollback; do not infer truth from predictions.

## Decision

The **complete online 70/15/10/5 feed remains unimplemented**; the existing V4/V5 allocation scaffold only works with caller-supplied synthetic eligibility and signals. It is suitable for deterministic backend/CI testing, not for an offline phone runtime or production feed ordering. Production should not depend on it until the requirements above are satisfied. Existing feed production readiness is a separate question and is also not certified here. See `FEED_DESIGN.md`, `PRE_PRODUCTION_CHECKLIST.md`, and the progress log for broader blockers.

## Offline brain-branch composition

`brain-mixed-feed-v1.ts` now combines synthetic graph scores and the offline V4 mixed feed. Its explicitly supplied blend and score mapping are experimental, not production policy. It changes no legacy exports and is not a route or integration. It does not establish visibility, trusted quality, identity, moderation, pagination or real-world fairness. The earlier reference to offline-only prototyping describes the original scaffold scope; the owner subsequently requested online server-side feed integration, which still requires safe prerequisites and separate deployment approval.

## Owner decisions after offline prototypes

For a 10-post page the owner selected 6 top / 2 rising / 1 fairness / 1 discovery when eligible candidates exist (V5 short-page allocation). The owner selected shadow evaluation before any brain-branch blend affects live output; the current composition remains a synthetic CI comparison and is not a live shadow path. Offline fallback should retain cached posts and hide brain links, with the acknowledged risk that text or other cached details may still contain sensitive information. The current partial implementation does not cover all stale display paths. These choices do not authorize deployment or resolve security, identity, scoring calibration, other page sizes or candidate availability.
