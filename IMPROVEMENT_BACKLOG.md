# Requested improvements — working backlog

The TSRG implementation is left unchanged. This document records work still needed; it is not evidence of a completed audit or production readiness.

## Implemented in this pass

- Story notes accept text, HTTP(S) links, local image/PDF files and HTML displayed as escaped text. Notes are stored only in this browser; files are not uploaded. The viewer offers a pause control for reading attachments. Local storage failures are surfaced.
- A local two-answer practice scenario can be created and scored. It is not shared and awards no XP. Attempt timing uses elapsed time and attempts are filtered by current user ID. This does not provide server-backed exams or cross-device sharing.
- Search now observes wouter's search string separately from the path, so changing `?q=` while staying on the search page can update the query.

## Completed in the fabrication cleanup (2026-12-17)

- Quick search and the Discover sidebar: the invented "Suggested Networks" and "Active Contributors" entries are gone. The rail shows the signed-in account's own newest Brains from the device store, or states that there are none, and every control navigates (`layout/DiscoverRail.tsx`, covered by `layout/discover-rail.render.test.tsx`).
- The Answer composer no longer offers a hard-coded bank of questions by invented authors; it lists real feed questions and shows an honest empty state.
- The fabricated leaderboard seed table, the twelve invented "cold start" posts and five dead modules were deleted. `pages/fabricated-content-guards.test.ts` keeps the invented names out.

## Remaining requested work

- Replace topics with circles throughout navigation, feed, search, APIs and storage. Preserve existing user data, old links and migration/rollback; proposal SQL (`0030`) exists and execution on Primary remains owner-gated.
- Post composition: **answer-to-decision-brain prefill is implemented** (`WizardModal` pre-populates title, description, and `"decision"` brain type from the active question + draft answer in `feed/PostCreator.tsx`, covered by `tests/answer-brain-prefill.test.tsx`); configurable readable note backgrounds (`lib/note-backgrounds.ts`) and local persistence (`use-posts` / IndexedDB) are verified.
- Scenario creator: **multiple questions, per-answer explanations, field-level validation, editing a saved scenario and deleting one are implemented** (`lib/practice-scenario.ts`, `hooks/use-daily-challenges.ts`, `feed/DailyChallengesSection.tsx`, 1–10 questions, local only). A written scenario is kept on later days instead of being replaced by the next daily set. Still open: moderated sharing, authoritative scoring and privacy/permissions — all need a server (see `docs/BLOCKED_WORK_PROPOSALS.md`).
- Brain branches: **atomic fork, per-branch snapshots, compare and a three-way merge with explicit conflict handling are implemented for this device** (`lib/brain-branch-merge.ts`, `idb.mergeLocalBrainBranch`, "Review & merge into main" in the branch manager). Still open: authenticated author review by someone other than the Brain's owner, and any merge across accounts — both need server authority (`0046` proposal SQL; see `docs/BLOCKED_WORK_PROPOSALS.md`).
- Pathways and real-human coordination: inspect and test user journeys and persistence; do not represent local-only collaboration as live multi-user coordination.
- Circles & Mutual Match: **5-tab `CirclePage`, Events/RSVPs, Invitations, and complete Circle parity client API + React Query hooks + fail-closed UI panels (`lib/api/circle-parity.ts`, `hooks/use-circle-parity.ts`, `community/CircleParityPanels.tsx`, `community/CircleRootAdmin.tsx`) are implemented behind frozen default-off gates** (`CIRCLE_RELEASE_GATES` + `env.features.sharedCircle*`, proposals `0036`–`0040`). **Mutual Matching Phases 1–3 + explicit opt-in consent (`20261218120000`–`150000`, `api-server/src/routes/matches.ts`, `feed/DailyTopMatches.tsx`, `hooks/use-matches.ts`, `profile/TagInput.tsx`) are shipped dark behind 4 default-off gates (`false`)**, with `PostCard` `localOnly` link/share guards and `safeStorage` migration completed. Local session room UI (`runtime/RealtimeSessionView.tsx`) is honestly labeled `"Local Session Room (no realtime server)"` and gates multi-participant local `MediaRecorder` capture behind explicit recording consent + chat notice; live multi-user coordination (`0045`) still needs realtime SFU transport, server media permissions, and two-account access verification before claiming live operation.
- Settings: **display and accessibility options (`lib/display-preferences.ts`), Advanced Diagnostics (`ui/diagnostics-card.tsx`), scoped local export, read-only Developer & Diagnostics section (`pages/SettingsPage.tsx` `#developer`), and automated route landmark assertions (`tests/e2e/routes.spec.ts`) are implemented.** Manual assistive-technology / screen-reader pass on physical devices remains open.
- Dependency audit: `npm audit --audit-level=low` reports 0 vulnerabilities; the unused `recharts` dependency was removed. Re-check before each release.
- API & TSRG offline contracts: triple-gated Express contracts + PGlite SQL proposals (`0033`–`0037`, `0041`–`0048`), fail-closed client block adapter (`lib/api/blocks.ts`), TSRG P1 primitives (`exposure-fairness-v1.ts`, `rising-velocity-v1.ts`, `snapshot-feed-adapter.ts`, `cold-start-comparison.test.ts`), and static CI RPC-contract verification (`npm run audit:rpc-contract`) are implemented and verified with all source/server release gates still `false`. Live SMS OTP (`0034`/`0042`), realtime WebRTC SFU (`0045`), email/push notification worker (`0036`/`0043`), and live database rollout remain blocked pending provider selection, maintenance-window reconciliation, and explicit gate release.

## Safety references

- WCAG 2.2 keyboard operation and visible focus: https://www.w3.org/TR/WCAG22/
- OWASP file-upload guidance: https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html. Current file checks are client-side usability checks, not sufficient security for a future upload service; server-side validation, safe storage and content handling are required.
