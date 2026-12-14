# Decisions and release gates — updated 14 December 2026

This file records only choices that are still open. Product and architecture decisions already made are stated below so they are not repeatedly reopened.

## Resolved product and architecture decisions

- **Authentication and identity:** Supabase Auth is the only active authentication provider. The verified Supabase Auth UUID is the canonical application identity. The active request path does not perform secondary identity mapping or shadow-user provisioning.
- **Application data:** Supabase Postgres and Storage are the supported cloud backend. Browser-local IndexedDB state must be labelled as local and must not be described as cloud-synced until the API confirms it.
- **Navigation:** Circles replace standalone Topics navigation. Keep legacy topic identifiers only where required for compatibility or internal classification.
- **Stories:** Stories are a core product surface and must be preserved. Local Story creation and expiry are separate from shared Story delivery; shared delivery remains disabled until media storage, owner authorization, cleanup and recovery are verified.
- **Discovery:** People/contact discovery must not appear as a live promise while the matching pipeline is paused. Any future contact discovery belongs in Settings and requires a reviewed consent, privacy and matching protocol.
- **Real Human Coordination:** An expert receives access only after the Brain owner explicitly grants, scopes and can revoke it. A mentorship relationship alone is not access.
- **Voting:** Original posts use commitment tiers Mouth = 0, Lunch = 1/3, House = 2/3 and Life = 1. Comments use binary upvote/downvote/remove. These systems must remain separate.
- **Ranking:** TSRG ranks eligible content; it is not a truth classifier, verified-expertise score or factual confidence measure. The 70/15/10/5 allocation is a target mix, not proof of live candidate pools.
- **Safety defaults:** Shared feed, Following, weighted votes, binary comment votes, shared Stories/Circles and Brain collaboration remain disabled until their individual authorization and recovery gates pass. No staking, slashing, automatic penalties or corpus publication is authorized.

## Remaining owner/operator decisions

1. **Primary recovery objectives.** Confirm acceptable recovery-point and recovery-time objectives, backup retention, authorized operators and the isolated restore destination. A connected primary backup including Auth state and Storage object bytes must be restored and verified before structural changes.
2. **API hosting.** Netlify is the selected static frontend host. The Express API is separate and needs a chosen HTTPS host, shared Redis, server-side Supabase service credentials, readiness monitoring and a reviewed routing/proxy design. Do not publish the frontend until the real API origin and runtime are verified.
3. **Data export and erasure.** Define what an account export includes across Postgres, Storage, IndexedDB and derived evidence; define deletion propagation, retention, legal holds, backup-restoration reconciliation and audit receipts. The current browser-local export/wipe is not a complete cloud export or account deletion.
4. **Reaction shadow evaluation.** Do not shadow-write against the live toggle endpoint. Before a shadow comparison is approved, define a non-mutating read-only comparison, denominator/coverage rules, stable reaction versioning and idempotent writer semantics. Require independent concurrency tests and a review period with zero unexplained divergences.
5. **Live ranking calibration.** Before enabling TSRG, define the reviewed outcome dataset, calibration window, cold-start treatment, privacy/opt-out behavior, subgroup and abuse evaluation, and latency/storage budgets. Rising and Fairness pools must have measured source signals before those labels are used.
6. **Realtime contract.** The current browser application does not rely on Postgres Changes subscriptions. Keep them out of the release contract unless a feature is deliberately designed, authorized and tested for realtime delivery.

## Current safe defaults

Until those decisions and technical gates are completed: do not apply structural migrations to connected projects, do not enable shared feature flags, do not treat CI fixture restores as primary recovery evidence, and do not claim a Netlify deployment or production readiness.
