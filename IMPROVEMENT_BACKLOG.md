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

- Replace topics with circles throughout navigation, feed, search, APIs and storage. Preserve existing user data, old links and migration/rollback; the requested permanent removal has not been performed.
- Post composition: create a custom decision brain from an answer; configurable readable backgrounds for text notes; verify publishing and media persistence end-to-end.
- Scenario creator: **multiple questions, per-answer explanations, field-level validation, editing a saved scenario and deleting one are implemented** (`lib/practice-scenario.ts`, `hooks/use-daily-challenges.ts`, 1–10 questions, local only). A written scenario is kept on later days instead of being replaced by the next daily set. Still open: moderated sharing, authoritative scoring and privacy/permissions — all need a server (see `docs/BLOCKED_WORK_PROPOSALS.md`).
- Brain branches: **atomic fork, per-branch snapshots, compare and a three-way merge with explicit conflict handling are implemented for this device** (`lib/brain-branch-merge.ts`, `idb.mergeLocalBrainBranch`, "Review & merge into main" in the branch manager). A node both sides changed, an id collision, a dangling answer or a lost starting question stops the merge with nothing written. Still open: authenticated author review by someone other than the Brain's owner, and any merge across accounts — both need server authority (see `docs/BLOCKED_WORK_PROPOSALS.md`).
- Pathways and real-human coordination: inspect and test user journeys and persistence; do not represent local-only collaboration as live multi-user coordination.
- Circles: real circle detail routes, membership, content and moderation; full-screen three-panel live room with library, participants and controls. Existing sessions are local-only and need a real-time service, media permissions, recording consent and access control before claiming live operation.
- Settings: **display and accessibility options are implemented** (reduce motion, larger text, higher contrast — device-local, applied at boot, `lib/display-preferences.ts`), and **Advanced now has a Diagnostics panel** (`ui/diagnostics-card.tsx`): the build tag the page declared, storage use where the browser exposes it, and per-store record counts for the active account, plus a copyable plain-text report. Anything the device cannot report is listed as unavailable rather than shown as zero, and nothing is uploaded. Data portability exists as an explicitly scoped "selected local data" export. Still open: a screen-reader pass on every route, and any developer option that would actually change behaviour (none are shown rather than shipping inert switches).
- Dependency audit: `npm audit` (all levels) reports 0 vulnerabilities as of 2026-12-17; the unused `recharts` dependency was removed. Re-check before each release.

## Safety references

- WCAG 2.2 keyboard operation and visible focus: https://www.w3.org/TR/WCAG22/
- OWASP file-upload guidance: https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html. Current file checks are client-side usability checks, not sufficient security for a future upload service; server-side validation, safe storage and content handling are required.
