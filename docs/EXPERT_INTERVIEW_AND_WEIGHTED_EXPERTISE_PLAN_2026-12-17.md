# Expert interview and weighted-expertise plan — 17 December 2026

**Status: interview sidebar LIVE for brain creation (phase 3); everything
beyond it still gated OFF.** The release interlock was flipped to `true` on
2026-12-17 by explicit owner instruction (Arena session, in reply to the
proposal that named the flip); see `lib/expert/release-gate.ts` for the
record. This document is a plan and an evidence record. It is not deployment
approval, and nothing here authorizes a migration or treating a score as
truth (AGENTS.md §1–§3). Weighted standing, server-side models, file intake
and institution features remain unbuilt and gated.

## 1. Vision

MindSpool lets experts "drain" their reasoning into Brains (yes/no reasoning
trees ending in outcomes) that others can run, fork, branch and improve. The
goal of this work is to make capturing that reasoning low-friction and
trustworthy, so institutions (hospitals, labs, schools, companies) can rely on
it.

Compared with a classic expert system, MindSpool deliberately differs:

| | Classic expert system | MindSpool |
|---|---|---|
| Knowledge source | A knowledge engineer interviews the expert and writes rules | The expert writes their own reasoning; an interviewer assists |
| Keeping it current | Slow and costly (the "knowledge-acquisition bottleneck") | Fork, branch, proposal and version history |
| Reasoning | Multi-condition rules plus an inference engine | Hand-authored decision paths |
| Trust | Rules are correct and tested | Named people stand behind claims; replay-tested against real cases |

The interviewer plays the knowledge-engineer role. **The expert remains the
author.**

## 2. Principles

1. The AI is a scribe and interviewer, never a source of truth.
2. Every AI proposal must cite transcript evidence spoken by the expert or
   taken from a source file — never evidence the interviewer wrote itself.
3. Proposals stay pending "ghost" nodes until the expert confirms them. A node
   the expert edited, confirmed or rejected can never be overwritten by the AI.
4. Every change is undoable and logged with who did it.
5. No claim of "100%", "verified" or "perfect extraction". Tacit knowledge
   cannot be fully verbalized; fidelity is measured, not asserted.
6. Weights rank claims; they do not prove them. Standing is computed
   server-side only and never shipped to the browser (AGENTS.md §3).
7. The owner keeps a veto over merges and the default fork (see §6).

## 3. What this change adds (`lib/expert/` + the interview sidebar; tested; first surface wired)

| Module | Purpose |
|---|---|
| `release-gate.ts` | Source-owned interlock, literal `false`. |
| `draft-session.ts` | Live-draft state: transcript, evidence-gated AI proposals, expert edits that always win, confirm/reject, undo/redo, audit log. Provenance is a sidecar, so `Node`, IndexedDB and API schemas are untouched. |
| `draft-to-brain.ts` | Turns only confirmed nodes into `Brain`/`Node`, clears and reports links to unconfirmed nodes, runs the existing `validateBrain`; not "ready" while proposals are pending. |
| `replay-validation.ts` | Runs a finished brain on real past cases the expert decided; reports agreement on those cases only, with an honesty note and a minimum-sample flag. |
| `gap-questions.ts` | Deterministic "what did you forget?" questions from validator issues (no model). |
| `interviewer-port.ts` | Swappable interviewer interface plus a model-free stub. |
| `boundary.test.ts` | Proves the gate is `false` and that no runtime code imports `lib/expert`. |

Tacit knowledge: a node may carry `judgment: { explained: false, exampleCaseIds }`
in the sidecar so "I just know" is stored honestly as judgment-based, with
example cases, instead of being forced into a made-up rule.

## 4. Issue register and disposition

| ID | Issue | Disposition |
|---|---|---|
| E-01 | No expert-interview foundation | **Done** — foundation (§9.1) + interview sidebar (§9.2, gate `true` since 2026-12-17 by owner instruction). |
| E-02 | AI could invent knowledge | **Mitigated in code**: evidence rule, pending nodes, expert lock. |
| E-03 | No measure of how faithfully a brain captures an expert | **Done**: replay validation (offline). |
| E-04 | Tacit knowledge has nowhere honest to live | **Done**: judgment note sidecar. |
| E-05 | Experts forget branches | **Done**: validator-driven gap questions. |
| E-06 | Model lock-in / data-privacy concern | **Done**: swappable port; model stays behind a server-side adapter. |
| E-07 | `npm audit`: critical advisory GHSA-p4f5-76q4-ffq7 in `vite` 8.3.0–8.3.6 (dev-server RCE). Present on main when this register was written. | **Resolved upstream — verified 2026-12-17**: this branch's lockfile pins `vite@8.3.8` (≥ patched release), `npm run security:audit` (`npm audit --audit-level=low`) reports **0 vulnerabilities**, and the lockfile needed no change. Owner should keep the audit step green in CI. |
| E-08 | Primary vs staging Supabase schemas differ (52 vs 73 public tables; 37 vs 83 migration records) | **Gated — not touched.** See `docs/PRIMARY_SCHEMA_RECONCILIATION_2026-12-13.md`. |
| E-09 | Primary development branch reports `MIGRATIONS_FAILED` | **Gated — not touched.** |
| E-10 | Primary leaked-password-protection warning | **Owner action** in the Supabase dashboard. |
| E-11 | Real two-account signed-JWT/PostgREST acceptance tests outstanding | **Gated.** |
| E-12 | Full connected backup/restore incl. Auth and Storage unverified | **Gated.** |
| E-13 | Express API / shared Redis unverified | **Owner/infra action.** |
| E-14 | README banner and PROGRESS baseline say the Arena branch is the GitHub default; a fresh clone shows `origin/HEAD -> main` and PR #106 targets `main` | **Resolved — verified 2026-12-17**: the GitHub API reports `default_branch: "main"`; the stale doc claims were corrected in this change. No settings action needed. |
| E-15 | Per-node weighted stakes (proposed during brainstorming) conflict with AGENTS.md §3 (weighted commitments apply to original posts only) | **Not built.** Needs an explicit owner contract change and a separate design before any code. |
| E-16 | Institution-readiness: private organizations, roles, SSO, signed versions, audit trail, public API/export format | **Roadmap** (§5, phase 6); each needs its own design and gates. |
| E-17 | Clinical/regulatory exposure for medical decision aids | **Legal review required** before any clinical claim; start with education and internal-protocol use. |

Per AGENTS.md §2 no connected Supabase migration or data mutation was run, no
migration history was edited, and no release flag was enabled.

## 5. Phased roadmap (each phase has an exit gate)

1. **Foundation** — this change. Gate: lint, typecheck, tests, build green; gate constant `false`.
2. **Interview to draft, offline** — a script feeds recorded sample interviews through the draft session using the stub interviewer. Gate: provenance and validator checks hold on 20 sample interviews. **Status: gate met on synthetic recorded-style fixtures** (`lib/expert/sample-interviews.ts`, runner `lib/expert/pipeline-proof.ts`, script `scripts/expert/pipeline-proof.ts`); real recorded interviews from domain experts are still outstanding before the claim extends beyond synthetic data.
3. **Sidebar UI** (small, collapsible; Interview / Refine / Manual modes) with ghost nodes written live, one-tap confirm, typing over a ghost replaces it, undo, visible changelog. Manual mode is the existing Wizard/Node editor; both paths share one draft and one validator. Gate: browser tests; works offline for manual. **Status: built** (`ExpertInterviewSidebar.tsx`, mounted by `Dashboard` via `+ Create → Brain Interview` / `?create=interview`; release-gated so it renders nothing while `EXPERT_INTERVIEW_RELEASE_APPROVED` is false). Deviation: Manual mode v1 is a sidebar-native list editor, NOT the wizard's `NodeEditor` — `NodeEditor` writes `skillRef`/`habitNote`/`attachments` fields that the draft sidecar does not carry, so reusing it verbatim would silently drop that data on build. It gets reused once the draft covers its field set.
4. **Self-hosted small model** behind `InterviewerPort`, server-side only. It only asks the next question and extracts structure; reading files, gap-finding and schema mapping stay classical. Gate: measured acceptance rate of AI-drafted nodes; no data leaves our infrastructure.
5. **File intake** — server-side text extraction and OCR with size/type limits and scanning; each source recorded as `source_refs` with a page anchor; no base64 source material inside nodes; private attachments stay out of shared snapshots (AGENTS.md §1).
6. **Institution features** — private organizations, roles, SSO, signed versions, audit trail, public API/export format.
7. **Weighted standing** (§6) — only after the contract question in E-15 is settled and the TSRG release gates are met.

## 6. Weighted standing (design intent, not implemented)

Owner-confirmed uses of weight: outcome trust, which answer path is shown
first, who may edit or merge, and which fork becomes default. Constraints:

- Computed on the server from trusted inputs; never computed or stored in the browser.
- Keep claim weight (how well-backed a node is) separate from authority (how reliable a person is in a tag) to avoid winner-take-all lock-in.
- A brain with no review shows "not yet reviewed", not a low score.
- Outcome trust is the weakest link on the path, shown beside — not merged with — structure and source presence.
- The brain owner keeps a final veto over merges and the default fork; a fork becomes default only after leading by a margin for a set period.
- Reuse the offline `brain-branch-rank-v1` and dampening helpers for simulation first.

## 7. Interviewer data policy

- Model calls run on the server; keys and conversation text never reach the browser.
- Ask for explicit consent before conversation text is processed; no training or retention of experts' data without a separate opt-in.
- Warn against entering patient or personal data.
- Interview transcripts and drafts are deleted with account erasure.
- Log AI-drafted versus expert-confirmed content in version history.

## 8. What "100%" means here

It is not claimed. Experts often know more than they can say. Instead:

- **Replay validation**: the expert runs a finished brain on 10+ real past cases not used to build it; the agreement rate is reported with its limits.
- **Judgment cases**: "I just know" is kept as judgment-based with examples and shown as such.
- **Trust labels** stay separated: structure, sources, human review. Never one merged "verified" badge.

## 9. Evidence for this change

- Baseline before changes: typecheck clean; brain-related suites 20 files / 136 tests passing.
- After: 5 new test files, 35 tests; combined with the brain suites 21 files / 151 tests passing; `eslint lib/expert` clean; `tsc` clean; `npm run build` succeeds.
- `npm audit` reports the pre-existing `vite` advisory (E-07); this change adds no dependencies.
- The complete suite exceeds a 5-minute sandbox limit, so exact-head CI is the authority for the full run.

### 9.1 Phase-2 follow-up (same branch)

- Removed the creation wizard's dead "Factors" step: the traits typed there were never persisted (`WizardModal` Step 2 fed nothing into `handleSave`), so it was silent data loss for experts. The wizard is now Basics → Questions.
- Added the phase-2 offline proof: 20 synthetic recorded-style interviews (5 domains × 4 flow variants: AI questions + expert outcomes, AI everything + expert edit over a ghost, source-grounded proposal, judgment sidecar + rejection). Runner asserts: all three anti-hallucination probes rejected per interview, AI overwrite of expert-touched nodes rejected, stub interviewer asks validator gap questions until "done", final build has 0 validator errors AND 0 warnings with no dropped links or pending ghosts, every AI-drafted node cites expert/source evidence, replay agreement matches the cases with the honesty note and small-sample flag.
- Result: 6 test files / 40 tests in `lib/expert` (45 across expert + brain suites, 69 with validator/view/sample suites); `npx tsx scripts/expert/pipeline-proof.ts` prints 20/20 PASS; `tsc` clean; `eslint` clean; build green.
- `lib/expert/boundary.test.ts` now skips `scripts/**` in the import scan: offline proof scripts never bundle into the app, and phase 2 requires such a script. Runtime code still may not import `lib/expert` (gate stays `false`).

### 9.2 Phase-3 follow-up (same branch, owner-authorized)

- **Release gate flipped** `false → true` (`lib/expert/release-gate.ts`), by explicit owner instruction on 2026-12-17 ("let's work on them all", replying to the option that named the flip). Gates at flip time: phase 1 green; phase 2 met on synthetic fixtures (real recorded interviews still outstanding — caveat stands). First wired surface: the interview sidebar only. Weighted standing, migrations, server-side models remain gated OFF.
- `lib/expert/boundary.test.ts` pins the gate state (a flip either way is now a reviewed source change that must update the test) and replaces the zero-import rule with an explicit allowlist of runtime importers (`ExpertInterviewSidebar.tsx`, `Dashboard.tsx`). Adding an importer = deliberate wiring review.
- **Interview sidebar** (`ExpertInterviewSidebar.tsx` + pure helpers `interview-flow.ts`, `rule-based-interviewer.ts`): Interview / Refine / Manual modes over ONE draft session and ONE validator; transcript import; deterministic "draft from my words" (expert "?" sentences → question ghosts, everything else → outcome ghosts, each citing exactly its own snippet); inline ghost edit replaces + confirms; branch wiring, root picker, manual editing, delete-as-reject; undo/redo; visible changelog; save refused while ghosts are pending or validator errors remain. Every rejection surfaces in the UI (`expert_locked`, `too_long`, …) — nothing fails silently.
- **Recording kit** (`docs/EXPERT_INTERVIEW_RECORDING_KIT.md`): consent script, interview questions, the `[expert]/[interviewer]/[source file.pdf p12]` transcript format, replay-case format, and what "done" means. Parser: `lib/expert/transcript-parse.ts` (fails loudly on unknown speakers — mislabelled speech must never become evidence). CLI lint: `scripts/expert/import-interview.ts`.
- Evidence: 10 expert-area test files / 60 tests green (`tsc` clean, `eslint` clean, full suite re-run below); sidebar render smoke-tested under happy-dom; full-suite run recorded in the final commit message.

### 9.3 Production-hardening pass (same branch)

Deep-testing and debugging of the expert system per AGENTS.md §4. Five defects found and fixed at root cause, each with focused tests:

1. **Cycle brains passed validation** (critical): `validateBrain` caught self-loops only; a two-question loop (q1.yes→q2, q2.yes→q1) validated clean, saved, and would walk forever in the runtime engine with an ever-growing path history — reachable from the interview sidebar's branch wiring. Added colored-DFS cycle detection (`cycle`, error) to the shared validator; gap questions gained a matching template; diamond topologies produce no false positives; self-loops still report once (`self-reference`). `saveDraft` now refuses to save a looped brain (tested end-to-end).
2. **Replay could silently substitute a root**: `replayCases` used reasoning-view's `resolveRootId`, whose UI fallback starts from the first question when the declared root is broken — measuring a brain other than the one validated. Replay is now strict: a missing/broken declared root marks every case invalid (`no root`) instead of fabricating agreement.
3. **BOM broke transcript import**: a byte-order mark before the first speaker tag failed as `unknown_speaker`. Parser strips it; Windows CRLF and filenames containing "p12" covered by tests.
4. **Silent data loss on close**: closing the sidebar discarded the draft without warning (the wizard confirms). Every close path (button, ESC, outside click) now funnels through one guard that asks before discarding real work.
5. **Undo-stack truncation was untested**: capped at `MAX_HISTORY=100`; behavior pinned by test (oldest steps become unrecoverable, newest 100 undoable) alongside caps for snippets (2000), junk speaker values never satisfying the evidence rule, explicit `null` branch clearing, and duplicate evidence ids.

Gates (AGENTS.md §4.5), this branch: `npm run lint` (eslint . + tsc) **green**; `npm run security:audit` **green — 0 vulnerabilities** (E-07 resolved upstream: lockfile pins `vite@8.3.8`, no lockfile change needed); `npm run build` **green**; full unit suite recorded in the final commit message. `npm run test:e2e` **could not run** in this sandbox (Playwright browser binaries not installed) — CI's browser run is the authority for that gate, as with the full-suite note above.

### 9.4 Deep-debug round (same branch)

Second adversarial pass over the whole expert surface; three issues fixed at root cause and one hardening gap closed:

1. **Transcript additions violated plan invariant 4** ("every change is undoable and logged"): `addSnippet` bypassed the undo stack and audit log entirely, so a pasted transcript could not be undone and never appeared in the changelog. Snapshots now carry the transcript; `addSnippet` commits with an `expert:add_snippet` log entry and takes an explicit `now` (the module stays pure — no `Date.now()` inside it). Undo of a snippet add is stack-safe with proposals: the invariant "every AI node cites existing transcript evidence" survives because the undo stack forces later changes to be undone first (asserted by the fuzz test over 500 ops).
2. **Silent partial transcript imports**: `addTranscriptText` returned success with the skipped-line reasons discarded — the UI said "Added N snippets" and never mentioned rejected lines, so experts could believe evidence was captured when it was not. `FlowResult` now carries `problems` on success and the sidebar lists skipped lines.
3. **Validator warnings swallowed at save**: `saveDraft` returned warnings (e.g. unreachable nodes) but the save path dropped them. The post-save status now lists them, and the auto-close was slowed so the expert can actually read them.
4. **New deterministic fuzz test** (`draft-session.fuzz.test.ts`): a seeded PRNG drives 500 mixed operations (snippets, proposals, expert upserts, confirm/reject, set-root, undo/redo) asserting the session invariants after every mutation — pending⇒ai_draft and untouched, expert-touched⇒never pending, every AI node cites existing evidence, stack caps, order uniqueness, root not rejected — plus undo/redo content round-trip equality (the audit log is intentionally excluded from that comparison because undo/redo actions are themselves logged). Two focused tests pin the fixes above.

### 9.5 Final sweep (same branch)

Third adversarial pass; five defects/hazards fixed:

1. **Manual-mode text edits flooded the undo history**: every keystroke committed an `expertUpsertNode` (one undo snapshot per character, evicting all earlier undo points). Text now commits once on blur; the input is uncontrolled with the stored text in its key so undo/redo remounts it with the fresh value; a stray focus (no change) commits nothing.
2. **Dead menu item when the gate is off**: "+ Create → Brain Interview" rendered unconditionally, so with the gate off it navigated to a sidebar that renders null — a click that does nothing. The item is now gated; the boundary allowlist gains `CreateMenu.tsx` as a reviewed importer.
3. **Duplicated gap-ordering logic**: the stub interviewer and the pipeline proof each re-derived "errors before warnings"; a drift would silently break the proof's ask-code predictions. Extracted `orderedGaps` in `interviewer-port.ts` as the single source both use.
4. **Dead `bad_source_ref` branch**: the transcript parser required ≥1 label character, so a blank `[source  ]` fell through to `unknown_speaker` and the dedicated error was unreachable. The label may now be empty; blank labels report `bad_source_ref`, and a bare `[source]` (no space) is a source line without a document reference. Both pinned by tests.
5. Recording-kit table row clarified (one utterance per line, and why).

Gates this round: `npm run lint` green; `npm run security:audit` green (0 vulnerabilities); `npm run build` green; expert-area suites 85 tests green; pipeline proof 20/20; full suite recorded in the commit message. `npm run test:e2e` remains unrunnable in this sandbox (no Playwright browser binaries) — CI is the authority.
