# MindSpool Engineering Rules

These rules apply to every contributor and coding agent. The active repository default branch must be discovered from GitHub before branching or merging; do not assume that `main` is authoritative.

## 1. Product contract — preserve these decisions

- The product is **MindSpool**, a social knowledge network focused on useful knowledge exchange, learning, collaboration and collective intelligence.
- **Supabase Auth is the sole active authentication provider.** Use the verified Supabase user UUID as the canonical identity. Do not introduce a second identity provider, shadow accounts or an alternate application data backend. Historical migrations and legacy identity artifacts must be assessed separately; do not delete them without a complete dependency and data-retention review.
- **Circles** are the user-facing home for shared interests and communities. Do not restore standalone Topics navigation. Legacy topic IDs may remain temporarily for database compatibility or internal classification.
- **Stories are a core feature and must be preserved.** Do not remove Stories or replace the current composer/viewer as part of unrelated work. Keep local media composition distinct from cross-account Story publishing; shared Story delivery remains gated until its storage, authorization and lifecycle path is verified.
- Contact and Gmail discovery belongs in **Settings**, not the main feed.
- **Real Human Coordination** is an owner-controlled expert-to-Brain collaboration workflow. A verified expert profile or mentorship relationship does not grant Brain access. The owner must grant, scope and revoke permissions. Contributors must use isolated branches and reviewable proposals; they must not silently overwrite the owner's main Brain.
- Keep private Brain attachments out of shared snapshots unless an independently reviewed, signed-media authorization path is implemented and tested.
- Keep ordinary post reactions, weighted post commitments, binary comment votes, TSRG ranking, moderation and authorization as distinct concepts. Never treat a ranking score, reaction tier, Wilson lower bound or capability estimate as a factual truth probability or proof of expertise.

## 2. Architecture and security invariants

- Browser and API identity must originate from a verified Supabase Auth session. Never trust a client-supplied owner ID, voter ID, role, permission, score or snapshot as authority.
- The API uses privileged Supabase access in some paths. **Service-role access bypasses ordinary RLS enforcement**, so every privileged route and RPC must enforce authenticated ownership and content authorization explicitly. RLS alone is not proof that a service-role route is safe.
- Check content authorization before candidate retrieval, protected reads, writes, ranking, comment access, and idempotency-receipt replay. Enforce audience/visibility, Circle membership, both-direction blocks, moderation/deletion eligibility, parent visibility and account restrictions.
- Fail closed when identity, authorization, moderation state, privacy scope or a required database result cannot be verified. Do not fall back to local ranking or stale cached private data as though it were authoritative.
- Keep source-owned release interlocks default-off. An environment variable, client flag, database row, successful unit test or synthetic fixture cannot independently authorize a live feature.
- **Never run a connected Supabase migration or data mutation** until the primary project identity, complete ordered migration ledger, live schema, function bodies, triggers, RLS policies, effective grants and writers have been reconciled; an encrypted backup has been restored into an isolated environment; a reviewed migration and rollback plan exists; and the owner has approved the migration window. Staging is not proof of primary state.
- Do not reset a database, edit migration history by hand, replace historical migrations, drop legacy identity/data tables, or enable release flags to work around schema drift.

## 3. Product-specific technical boundaries

- Weighted commitments apply only to original posts: Mouth = 0, Lunch = 1/3, House = 2/3, Life = 1. Preserve explicit-choice provenance and legacy defaults; do not infer a user's deliberate tier from old rows.
- Comment voting is binary upvote/downvote/remove. Do not add weighted comment targets or mix comment votes into the original-post commitment score.
- TSRG is intended to be server-authoritative. Do not ship voter histories, cohort matrices, per-user ranking vectors or ranking aggregates to the browser. The intended 70/15/10/5 Top/Rising/Fairness/Discovery allocation is a product target, not evidence that the live candidate pipeline is implemented or that content is true.
- A bounded page scorer is not a globally stable paginated feed. Do not claim cross-page ranking stability without a server-owned feed session/snapshot or another tested ordering contract.
- Offline/local IndexedDB state must be labelled and treated as local. Never present a local branch, commit, Story upload or Brain snapshot as cloud-synced until the server confirms it.

## 4. Required engineering workflow

1. **Inspect before editing.** Check the active default branch, worktree/branch state, recent PRs, relevant code, database contracts and product docs. Map the full flow from UI to hook/client, API, database and back.
2. Break the work into small, independently verifiable fragments. Identify dependencies and safety boundaries before editing.
3. Find and fix root causes. Do not mask errors, weaken types, skip failing tests, add fake success toasts, or ship placeholders as completed features.
4. Add or update focused tests with each behavior change. Cover authorization, retries/idempotency, offline behavior, stale revisions, concurrency and failure paths where relevant.
5. After each fragment, run the narrow tests, then run the repository gates where feasible:
   - `npm run lint`
   - `npm test`
   - `npm run security:audit`
   - `npm run build`
   - `npm run test:e2e`
   Report any environment-dependent checks that could not run. A skipped deployment job is not a successful deployment.
6. Update `PROGRESS.md` with evidence. Check an item only when the corresponding work is tested and committed. Keep unverified external/database actions unchecked.
7. Use focused branches and pull requests. Inspect the diff for unrelated runtime, auth, data or navigation changes. Never merge a stale branch wholesale because its name looks familiar.
8. Verify the exact final commit's CI and review feedback before merging. Keep a PR draft while connected authorization, migration, backup/restore or product acceptance gates remain unresolved.

## 5. Agent skills

Reusable engineering skills are mirrored under `.agents/skills/` and `.claude/skills/`. Read the relevant `.agents/skills/<skill>/SKILL.md` before applying a skill; keep both copies in sync. These libraries guide work but do not override the product, security or release invariants above.

Do not assume a skill requires tools that are unavailable in the current environment. In particular, do not claim to have run multi-agent or external CLI workflows when they were not actually executed.
