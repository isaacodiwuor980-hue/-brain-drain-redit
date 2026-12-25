# Remaining work — full plan before execution

Status: **plan written and executed 2026-12-17** on
`arena/10f21561-brain-drain-redit`. Items A–E are shipped and tested; items F–P are recorded in
`docs/BLOCKED_WORK_PROPOSALS.md` with the exact change each one needs. This document is the source of truth for what was left,
what can be finished inside the project's gates, and what cannot — with the reason, so nothing is
quietly dropped.

## 1. Method

Three sources were reconciled:

1. `docs/FB_PARITY_BLUEPRINT.md` §10 — the eight "known, not hidden" gaps.
2. `IMPROVEMENT_BACKLOG.md` — the requested-but-unfinished list.
3. A code audit for controls that exist without a real effect, and for requested features that are
   described in copy but not built.

Each item is classified by what it actually needs:

- **LOCAL** — doable with device storage and existing types. Ship now.
- **SERVER** — needs a new table/column, an RPC, or a transport. **Blocked**: the project rules say
  no DDL on the primary database and no edits to `content-release-gates.ts`.
- **GATE** — the code path exists but a feature gate is hard-frozen. **Blocked** until the owner
  flips it.

## 2. Inventory and decisions

| #   | Item                                                                                 | Needs                              | Decision               |
| --- | ------------------------------------------------------------------------------------ | ---------------------------------- | ---------------------- |
| A   | Settings: display & accessibility preferences (reduce motion, larger text, contrast) | LOCAL                              | **Do now**             |
| B   | Note posts: readable background choice                                               | LOCAL                              | **Do now**             |
| C   | Practice scenario editor: multiple questions, per-answer explanations                | LOCAL                              | **Do now**             |
| D   | Verify publishing + media/attachment persistence end to end                          | TEST                               | **Do now**             |
| E   | Data portability: verify the existing local export covers what the UI claims         | TEST                               | **Do now**             |
| F   | Replace Topics with Circles in storage (drop `topicId` columns/rows)                 | SERVER + migration + rollback      | **Blocked — proposal** |
| G   | Shared Circles: join, roles, charter, review queue, moderation                       | GATE (`sharedCircles` hard-frozen) | **Blocked — proposal** |
| H   | Circle settings on a shared Circle (PATCH path)                                      | GATE (same gate; endpoint exists)  | **Blocked — proposal** |
| I   | Per-field audience enforcement (followers/friends graph)                             | SERVER (graph + enforcement)       | **Blocked — proposal** |
| J   | Phone verification                                                                   | SERVER + SMS provider              | **Blocked — proposal** |
| K   | Circle notification delivery (push/email)                                            | SERVER + transport                 | **Blocked — proposal** |
| L   | Cross-device saved posts                                                             | SERVER (bookmark column/table)     | **Blocked — proposal** |
| M   | Server-authoritative points, streaks, badges, leaderboards                           | SERVER                             | **Blocked — proposal** |
| N   | Full-screen live room (participants, media, recording consent)                       | SERVER (realtime + media)          | **Blocked — proposal** |
| O   | Brain branches: atomic fork, review/merge with conflict handling                     | SERVER (authority) for shared merges | **Local delivered; server — proposal** |
| P   | Moderation self-service ("Manage your content")                                      | GATE (moderation ops)              | **Blocked — proposal** |

Blocked items are not silently dropped: each gets a written proposal with the exact change and the
acceptance test that would prove it (`docs/BLOCKED_WORK_PROPOSALS.md`), and every one of them stays
declared unavailable in the UI with a plain reason.

## 3. What ships in this pass

### A. Display & accessibility preferences (LOCAL)

- `lib/display-preferences.ts`: typed store with `reduceMotion`, `textScale` (`default|large`),
  `contrast` (`default|high`); defensive reads (private mode, corrupt JSON), and
  `applyDisplayPreferences()` writing `data-reduce-motion`, `data-text-scale`, `data-contrast` on
  `<html>`.
- Applied at boot (`main.tsx`) so the first paint already honours the choice, and immediately when a
  control changes.
- CSS in `index.css` that makes each option real: motion/transition suppression, a 112.5% root font
  size, and a higher-contrast palette. No option is decorative.
- Settings gains a **Display & accessibility** section with three labelled controls and a line
  stating that these preferences are stored on this device only.
- Acceptance: unit tests (defaults, persistence, corrupt value fallback, attribute application) and
  a render test proving the controls reflect and write the stored state.

### B. Note background choice (LOCAL)

- `lib/note-backgrounds.ts`: a small, contrast-checked palette (`default`, `parchment`, `sage`,
  `dusk`) with token classes for background, text and border; `isNoteBackground()` guard.
- Composer's note mode gets a labelled radio group with swatches; the chosen key is stored on the
  post as `noteBackground`.
- `PostCard` renders a note post with the stored background, falling back to `default` for legacy
  posts and unknown values.
- Acceptance: unit tests for the palette and guard; render test that a stored background is applied
  and an unknown one degrades to default.

### C. Practice scenario editor (LOCAL)

- `lib/practice-scenario.ts`: pure builder + validator. A draft is a list of questions, each with a
  prompt, two options, an optional explanation per option and which option is correct.
  `validateScenarioDraft()` returns field-level errors; `toPracticeChallenge()` produces the
  `DailyChallenge` shape the store already accepts (`scenarios[]`).
- Limits stated in copy: 1–10 questions, both answers required, explanations optional, 500/300 char
  caps matching the stored limits.
- The inline form in `feed/DailyChallengesSection.tsx` becomes repeatable (add/remove question),
  with explanations, and keeps the existing honest disclosure: local only, not shared, no XP.
- Acceptance: unit tests for validation and conversion (including trimming, the 10-question cap and
  correct-answer mapping), plus the existing challenge flows staying green.

### D. Publishing and media persistence (TEST)

- An integration test that publishes a note carrying media URLs and note attachments through the
  same local repository the app uses, then reads it back from IndexedDB and asserts every field
  survived — the claim the composer makes when it says the note is saved on this device.

### E. Data portability (TEST)

- Assert the existing export covers exactly what the Settings copy promises (account-scoped brains
  and nodes, no other account's rows, no cloud metadata stubs).

## 4. Execution order

1. Write this plan and the blocked-work proposals.
2. A → B → C, each with its own tests, running the focused suites after each step.
3. D → E verification tests.
4. Full gates: `npm run lint` (eslint + `tsc --noEmit`), `npm test`, `npm run build`,
   `npm run security:audit`, smoke suite on the dev server **and** against `node dist/server.cjs`.
5. Update `CHANGELOG.md`, `IMPROVEMENT_BACKLOG.md`, `docs/FB_PARITY_BLUEPRINT.md`, `worklog.md`;
   commit and push to the session branch.

## 4b. Measured result (2026-12-17)

- `npm run lint` (eslint + `tsc --noEmit`): clean
- `npm test`: **368 files / 1825 tests passed**
- `npm run build`: clean
- `npm run security:audit`: 0 vulnerabilities
- smoke suite: **38/38** on the dev server and **38/38** against `node dist/server.cjs`
- no edits to `content-release-gates.ts`, no DDL, `supabase/proposals/*` untouched

## 4c. Second pass — the blocked items, done as far as the rules allow (2026-12-17)

Three of the blocked items were taken as far as they can go without flipping a gate or applying DDL:

| Item                           | Delivered                                                                                                    | Evidence                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| F. Topics → Circles in storage | `supabase/proposals/0030_topics_to_circles_storage_v1.sql` (additive phase 1 + `restore_topic_storage_v1()`) | `topics-to-circles.migration.test.ts`, 7 tests on a PGlite replay      |
| L. Cross-device saved posts    | proposal `0031_saved_posts_v1.sql`, route `api-server/src/routes/saved-posts.ts`                             | `saved-posts.http.test.ts` (8) + `saved-posts.migration.test.ts` (7)   |
| P. Owner content removal       | proposal `0029_owner_post_removal_v1.sql`, route `api-server/src/routes/post-removal.ts`                     | `post-removal.http.test.ts` (9) + `post-removal.migration.test.ts` (8) |

## 4d. Third pass & follow-up proposals (inert behind frozen gates)

The remaining blocked list was taken as far as the rules allow. Everything below is written, tested on
a disposable database or mocked provider state, and inert behind a server flag or frozen gate (`content-release-gates.ts` / `circle-release-gates.ts`).

| Item                          | Delivered                                                                                                          | Evidence                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| M. XP + leaderboard           | proposals `0033` / `0044`, `api-server/src/routes/xp.ts`                                                           | `xp.http.test.ts` (10) + `xp.migration.test.ts` (8) + `blocked-proposals-i-o.migration.test.ts` |
| J. Phone verification         | proposals `0034` / `0042`, `src/lib/sms.ts`, `src/routes/phone-verification.ts`                                    | `phone-verification.http.test.ts` (12) + `.migration.test.ts` (9) + `blocked-proposals-i-o.migration.test.ts` |
| I. Per-field audience         | proposals `0035` / `0041`, `src/routes/profile-fields.ts`, `src/routes/post-field-audience.ts`                   | `profile-fields.*` + `post-field-audience.http.test.ts` + `blocked-proposals-i-o.migration.test.ts` |
| K. Circle notifications       | proposals `0036` / `0043`, `src/lib/email.ts`, `src/lib/circle-notification-worker.ts`, `src/routes/circle-notifications.ts` | `circle-notifications.*` + `circle-notification-worker.test.ts` + `blocked-proposals-i-o.migration.test.ts` |
| G/H. Shared Circles           | proposal `0037` + `0036`–`0040` Circle parity proposals & routers                                                  | `shared-circles.migration.test.ts` (8) + `circle-*.migration.test.ts` + `circle-parity.*.test.ts` |
| N. Live room contract         | proposal `0045`, `api-server/src/routes/live-rooms.ts` (WebRTC SFU remains blocked)                                | `live-rooms.http.test.ts` (2) + `blocked-proposals-i-o.migration.test.ts`            |
| Q. Bilateral user blocks      | proposal `0047`, `api-server/src/routes/blocks.ts`, `lib/api/blocks.ts`                                            | `blocks.http.test.ts` (3) + `blocks.migration.test.ts` (3) + `lib/api/blocks.test.ts` |
| R. Account export & erasure   | proposal `0048`, `api-server/src/routes/account-lifecycle.ts`                                                      | `account-lifecycle.http.test.ts` (3) + `account-lifecycle.migration.test.ts` (2)    |

### 4e. Branch merge (item O) — the device-local half, 2026-12-17

Merge semantics were decided for this device rather than left open: a three-way merge over node graphs,
using fork lineage for identity and fork-time baseline fingerprints for "who changed this". Both sides
changed is a conflict; id collisions, dangling answers and lost roots are conflicts; deletions are not
merged. `mergeLocalBrainBranch` runs read → merge → write in one IndexedDB transaction, so a conflict
leaves storage untouched, and the branch manager exposes it as "Review & merge into main".

Evidence: `lib/brain-branch-merge.test.ts` + `lib/db.brain-branch-merge.test.ts`.

Still open, with reasons:

- **N. Live room** — needs a realtime SFU/provider plus media and recording consent. None exists here.
- **O (server half)** — merging branches across accounts, and review by anyone other than the Brain's
  owner, needs the shared-Circle authority model from G/H and active `brainCollaboration` release (`0046`).

No gate was flipped, no DDL was applied, and `supabase/proposals/*` is still proposal-only. Every gated
route stays off by default behind frozen release gates (`404 FEATURE_DISABLED`); the phone and email paths
answer `503` with the missing provider named when their flag is on without configured transport.

## 5. Definition of done

- Every LOCAL item implemented, reachable in the UI, and covered by a test that fails if the
  behaviour regresses.
- Every SERVER/GATE item documented in `docs/BLOCKED_WORK_PROPOSALS.md` and still declared
  unavailable in the UI.
- No edits to `content-release-gates.ts`, no DDL applied, `supabase/proposals/*` untouched and
  proposal-only.
- All gates green, including the production build and the prod-mode smoke run.
