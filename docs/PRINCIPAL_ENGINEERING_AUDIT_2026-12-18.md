# Principal Engineering Audit — MindSpool / Brain Drain codebase

**Date:** 2026-12-18 · **Branch:** `arena/b631532c-brain-drain-redit` (head `8817c69`)
**Method:** zero-trust source inspection of every layer (boot → UI → hooks → API → data), automated pattern sweeps over the full tree, live probing of the production server, and the repository's own test/stress/smoke suites. Every claim below is backed by file:line evidence or a command result from this session. Nothing is assumed to work because it "looks fine".

**Scope of verified code:** ~48,000 lines TS/TSX across `pages/` (12 files, 5.7k), `feed/` (14 files, 4.6k), `hooks/` (30 files, 5.7k), `lib/` (120 files, 16.1k), `api-server/src/` (51 files, 10.4k), plus `community/`, `profile/`, `layout/`, `runtime/`, `ui/`, `auth/`. 340 test files / 1,653 tests, 32 API route modules.

---

## PHASE 1 — FULL SYSTEM DECONSTRUCTION

### 1.1 Engineering essay: how the system works, first load to final action

**Boot sequence.** The browser receives `index.html` (server pins it `no-cache, no-store, must-revalidate`, `server.ts:225`). Before any application code, two synchronous same-origin scripts run under a strict `script-src 'self'` CSP: `/sw-killer.js` (unregisters stale service workers that caused the historical stale-cache bugs; verified live: contains `serviceWorker` + `unregister`) and `/crypto-polyfill.js` (crypto.randomUUID fallback). `/font-loader.js` loads Google Fonts asynchronously without inline handlers (CSP-safe). `main.tsx` installs the global error monitor **before** React mounts, so mount-time crashes are captured, then renders `App`.

**Routing shell.** `App.tsx` runs wouter inside a `Suspense` + route-scoped `ErrorBoundary` (App.tsx:80–160). Every page is a lazy chunk (13 routes + lazy modals). The error boundary is deliberately *not* auto-redirecting (App.tsx:166: "PERMANENT FIX: do NOT auto-redirect to /") — it renders an actionable fallback with a bug-report dialog; the old redirect loop produced blank screens. A global `RouteErrorBoundary` wraps the switch so one crashed page never kills the shell. `/topics/*` is a legacy redirect (product contract: Circles replaced Topics). A `NotFound` route catches the tail.

**Identity.** `auth/AuthContext.tsx` (488 lines) is the single identity source. On mount it restores the Supabase session asynchronously; a `mounted` flag plus a monotonic `authGenerationRef` (AuthContext.tsx:146–149) invalidate stale async completions — the classic sign-in/sign-out race is structurally prevented (pinned by `auth/AuthContext.race.test.tsx`). Supabase Auth is the *only* provider (product invariant); a local guest mode exists but is explicitly typed as guest (`isGuestUser`), and server routes refuse to treat guest/local identities as verified authority. Sign-in errors surface as typed states (e.g. `passwordRecoveryRequired`), not generic failures.

**Data architecture — three planes.**
1. *Local plane (IndexedDB):* `lib/db.ts` (v21, ~1,700 lines) owns brains, branches, nodes, boards, skills, habits, milestones, XP, stories, notifications and more. Durability is `tx.oncomplete` (not `request.onsuccess` — pinned by smoke test), upgrades are additive and guarded (`db.room-upgrade.test.ts`, `db.strict-get.test.ts`). Local branches fork with an `idMap`, `forked_from_node_id` provenance and ownership checks (`lib/db.ts:999–1078`) — reviewed this session at source level.
2. *Online plane (Supabase via API):* `lib/api-client.ts` (230 lines) is disciplined: per-request `AbortController` timeout, exponential backoff with **full jitter** (`computeBackoffMs`, api-client.ts:44 — anti-thundering-herd), retries **restricted to GET/HEAD** (api-client.ts:128: "A timeout, network error or 5xx can occur after a write committed" — writes are never auto-retried), `Retry-After` honored, typed `ApiError`. Weighted-vote writes are a separate two-step protocol (`lib/api/weighted-votes.ts`): `expectedRevision` CAS + `operationId` idempotency + `needs_review` reconciliation state; uncertain errors trigger a state re-read before another choice (`hooks/use-weighted-post-vote.ts:24–33`).
3. *Offline queue plane:* `lib/offline-sync.ts` — every queued action is scoped to the active Supabase user id (legacy/unscoped entries never replay), carries `retryCount`/`nextAttemptAt` backoff, has a **dead-letter queue** after max retries (poison actions can't block the queue), and unreadable queue data fails closed ("null means unreadable or malformed, never an empty confirmed queue", offline-sync.ts:39). Pinned by `offline-post-replay`, `offline-reaction-safety`, `offline-storage-failure` tests.

**Server.** `server.ts` + `api-server/src/app.ts` form an Express 5 API (also wrapped for Netlify functions via `netlify/functions/api.mts`). Layers, in order: trust-proxy parsing → security headers on every response (verified live in production mode: `Strict-Transport-Security`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP with `base-uri`/`form-action`/`object-src 'none'`/`frame-ancestors`) → compression → maintenance gate (hot-readable per request, `/api/healthz` exempt, `server.ts:104–112`) → pino-http logging → JSON body limit (`config.bodyLimit`, default 256 kb) → **tiered rate limiting** (`api-server/src/lib/rate-limit.ts`): per-route budgets (read/write/auth/media) backed by shared Redis in production and — by explicit design — **fail-closed** when Redis is absent ("Production must not silently downgrade a fleet-wide limit to per-instance memory", rate-limit.ts:38–39), with an in-memory fallback in development only → route table (32 modules, `routes/index.ts`) → JSON 404 for unknown `/api/*` (never SPA HTML — B-7 fix) → SPA catch-all → Sentry error middleware (no-op without DSN).

**Authorization posture.** The tree enforces "fail closed" structurally: `CONTENT_RELEASE_GATES` (`api-server/src/lib/content-release-gates.ts`) freezes 15 shared-content surfaces to `false` (shared posts/comments/circles/stories/messaging/habits/following, weighted votes, TSRG snapshots, brain snapshot CAS, brain collaboration, mentorship, feed-interest tracking, legacy topic discovery, moderation ops) plus route-level source literals (`SHARED_POST_FEED_READ_RELEASE_APPROVED`, `TSRG_LIVE_RELEASE_APPROVED`, `BINARY_COMMENT_VOTE_RELEASE_APPROVED = false`). One owner-authorized interlock is open: `EXPERT_INTERVIEW_RELEASE_APPROVED = true` (`lib/expert/release-gate.ts`). These are **non-overridable by env vars or DB flags** — correct per the release doctrine. Where routes run privileged (service-role) access they check ownership explicitly (e.g. brain-share flow requires verified default branch + revision match, `BrainDrawer.tsx:82–125`).

**Rendering safety.** The one `dangerouslySetInnerHTML` in the app (PostCard.tsx:530, note attachments) passes through `lib/sanitize-html.ts`: inert `DOMParser` parse → comment stripping → subtree-drop list (script/style/iframe/form/svg/math/…) → attribute allowlist with `on*`/`style` stripping → URL allowlist on `href/src/srcset/xlink:href/poster/background` (blocks `javascript:`, `data:text/*`, protocol-relative) → link hardening (`noopener noreferrer nofollow`) → unknown-tag unwrap. Non-DOM environments fall back to full text-escaping. Unit-tested (`lib/sanitize-html.test.ts`). This is a textbook defense-at-render-boundary that also protects legacy DB rows.

**Failure semantics.** Route errors never leak internals (feed.ts catch: "Do not return or log upstream payloads which may contain user data"). `/api/ready` reports a checks breakdown and fails closed when required deps are down; `/api/healthz` is pure liveness. Shutdown is graceful (SIGTERM/SIGINT → `server.close`, 10 s force-exit guard; `uncaughtException`/`unhandledRejection` log + Sentry without killing the process — deliberate, documented at `server.ts:270–290`).

### 1.2 Feature-by-feature flow traces (Click → handler → state → I/O → render)

| # | Journey | Verified flow | Failure behavior verified |
|---|---------|--------------|---------------------------|
| 1 | **Sign in** | Auth gate → `supabaseAuth.signInWithGoogle/Password` → generation-checked `setUser` → AppShell hydrate | Stale-session race killed by `authGenerationRef`; sign-in busy state (`signingIn`) blocks double-submit; guest fallback labelled |
| 2 | **Create post** | PostCreator → validation (empty content blocked) → `isPublishing` disables all four publish buttons (PostCreator.tsx:1581–1624) → local IDB write → server sync when available | Offline: queued (owner-scoped); failure: typed toast, no fake success |
| 3 | **Weighted vote** | Upvote/Challenge opens tier dialog → `weightedVote.submit({direction, tier})` → server CAS (`expectedRevision`, `operationId`) → cache update | Re-entrancy blocked by dialog + `isSubmitting`; uncertain outcomes (`0/408/409/429/5xx`) force a state reconciliation before re-vote; this session restored the variable-reward roll (80/15/4/1) with dynamic confetti import and haptic tiers |
| 4 | **Comment** | CommentThreadModal → CommentThread → `addComment` with `if (isSubmitting) return` guard (CommentThread.tsx:174) → 4-river taxonomy | Binary comment votes rendered disabled (release gate); weighted tiers structurally impossible on comments (`weightedCommentVotingAvailable() = false`) |
| 5 | **Story** | StoriesBar timer (rAF-throttled progress, `progressRef >= 100` idempotence clamp, StoriesBar.tsx:290–315) → viewer | Shared story delivery returns `404 FEATURE_DISABLED` (stories.ts:99–116); local media stays local and labelled |
| 6 | **Brain edit / fork / sync** | BrainDrawer → NodeEditor → IDB tx (`tx.oncomplete`) → fork via `idMap` with `forked_from_node_id` → cloud share via `saveBrainSnapshot` CAS | Revision mismatch refuses the save with "no overwrite was attempted" (BrainDrawer.tsx:98–102); un-persisted local marker produces an honest "Reload before editing" warning |
| 7 | **Expert interview** | Sidebar (owner id never trusted as authority, prop comment at :62) → draft session with evidence-gated AI proposals → expert locks ("locked from AI overwrites") → confirm-only `buildBrainFromDraft` | Close guard confirms before discarding work; replay validation refuses fallback roots and needs `MIN_CASES_FOR_CLAIM = 10` before claims |
| 8 | **Circle admin** | CircleRootAdmin → approve/promote/demote/observer/transfer → server mutation → member list refresh | try/catch + destructive toasts exist — **but no in-flight button guard** (Finding M-1) |
| 9 | **Search** | SearchPage → `/api/v1/search/skills` (rule → FTS → pgvector layers, layer 3 gracefully skipped) | 503 "Skill search is temporarily unavailable" when backend absent (fail-closed, never a fake empty result); local recent-searches use `safeStorage` + try-guarded parse |
| 10 | **Offline replay** | Queue action (owner-scoped) → backoff → replay → dead-letter after 5 retries | Unreadable queue preserved for recovery; uncertain server outcomes reconcile, never blind-retry |

### 1.3 First-principles interrogation (sampled element-by-element, full sweep ran)

- **Why does each surface exist where it does?** Nav matches the product contract (Circles not Topics; contact discovery in Settings). Legacy surfaces are redirects/tombstones, not zombie UI. Dead controls exist only in one place (BrainDrawer Settings tab, Finding L-3).
- **How does it execute under the hood?** Every journey above was traced to its actual module and verified against source, not comments (the comments themselves were audited for truthfulness — one stale comment found and fixed earlier this session: the feed SWR warmup claim in `server.ts`).
- **What happens on failure/malformed/spam input?** Sanitizer drops scriptable subtrees; JSON.parse on persisted blobs is try-guarded at every inspected site (PostCard:200/212, HomeFeed:234, SearchPage:36, offline-sync:44); `storage` APIs are wrapped (`safeStorage`, storage-blocked tests); the API rejects unknown JSON with 400 and unknown routes with JSON 404; malformed bearer tokens classify as 401 (fixed earlier this session — previously 500); spam-clicking is guarded at the strongest sites (PostCreator, CommentThread, vote dialog) and unguarded at Circle admin (M-1).

---

## PHASE 2 — SIMULATED QA, STRESS & BUG FINDINGS

Verification evidence this session: full vitest suite **1,653/1,653** (340 files), eslint + tsc clean, `npm audit` 0 vulnerabilities, production build green, feature smoke **38/38 & 36/36** (both harnesses, production mode), backend stress **26/26** incl. 50-parallel and 30-mixed bursts with zero 5xx-as-crash, live header/endpoint probes against the production server.

### Findings (ranked)

| ID | Severity | Finding | Evidence | Impact |
|----|----------|---------|----------|--------|
| **H-1** | **HIGH** (privacy) | **User-pasted content and social-media screenshots are git-tracked in `upload/`** — 7 `Pasted Content_*.txt` (≈300 KB) + 3 PNGs incl. `Screenshot_*_Facebook.png`, `Screenshot_*_Chrome.png`. One 121 KB paste contains 22 `password`- and 16 `token`-matching lines with 60 `supabase` mentions (pattern counts only; content deliberately not reproduced). No code imports any of it (dead weight), and `.gitignore` covers `screenshots/` but not `upload/`. | `git ls-files upload/`; pattern scan | Potential personal/credential material in a repo pushed to GitHub. Requires owner data-retention review before removal (history purge needs a separate decision); any live-looking values must be rotated. |
| **H-2** | **HIGH** (product) | **The core engagement loops are interlocked off**: weighted votes, shared feed, following, points/XP ("Points are temporarily paused"), reputation bonuses, shared stories/circles/comments. The app is honestly labelled, but daily-active value currently rests on local brains/missions/expert interviews. This is deliberate release doctrine — listed here because the retention risk is structural and the acceptance gates that would unlock it are the single highest-leverage workstream. | `content-release-gates.ts`; `reputation-vote-bonus-disabled.test.tsx`; UI labels sweep | Retention/depth risk until gates clear; also protects against premature exposure — the tradeoff is intentional but should be actively worked, not parked. |
| **M-1** | **MEDIUM** | **Circle admin mutations lack in-flight guards**: Approve/Promote/Demote/Observer/**Transfer Stewardship**/Charter Save fire immediately on every click with no `disabled`/busy state during the await. Double-click issues duplicate mutations; a fast second failure toast can overwrite the success toast (e.g. "Approval failed" after "Join request approved"). Server-side transition checks absorb the worst case, so this is UX/consistency, not data corruption. | `community/CircleRootAdmin.tsx:215–299` | Confused admins, noisy audit trails, trust erosion in the one owner-controlled destructive flow (stewardship transfer). |
| **M-2** | **MEDIUM** (security depth) | **CSP `style-src 'unsafe-inline'`** remains in the production CSP. `script-src` is strict, so script execution is well contained, but inline-style permission leaves the residual CSS-injection/exfiltration class open if any future sink accepts style-bearing input. | Live header probe; `server.ts:63` | Low-probability, real-class risk; industry standard is nonce/hash-based style CSP at this maturity level. |
| **M-3** | **MEDIUM** | **Comment "Post" button has no busy affordance**: re-entry is guarded (`if (isSubmitting) return`, CommentThread.tsx:174) but the button never shows pending state or disables during the await — users hammering "Post" get silent no-ops with no feedback (perceived dead click). | `feed/CommentThread.tsx:412,472` | "Dead click" perception in the highest-frequency interaction after voting. |
| **L-1** | **LOW** | **pino-http logs routine fail-closed 503s as `"request errored"` with full error stacks** (every gated/unconfigured probe). Log-noise inflation misleads ops triage during incidents. | Live log tail during smoke/stress | Slower incident response; alert fatigue. |
| **L-2** | **LOW** | **`index.html` build-version meta is stale** (`2026-11-07-phase3-audit-fixes`) — it predates the current tree and misreports what is deployed. | `index.html:9` | Support/debug friction; version-claims integrity. |
| **L-3** | **LOW** | **BrainDrawer Settings tab is largely dead controls**: switches/checkboxes with `aria-label="Setting not connected"` (Wikis, Issues, Discussions, PR merge settings). GitHub-shaped placeholders inside a product surface. | `BrainDrawer.tsx:1230–1300` | Honesty/UX debt; users toggle things that cannot do anything. |
| **L-4** | **LOW** | `.gitignore` omits `upload/`; `screenshots/` is ignored while actual screenshots live in `upload/`. | `.gitignore` | Recurrence risk for H-1. |

### Verified-clean list (audited and found sound — recorded for trust)

Hooks-order/crash class repo-wide (automated sweep: **0 early-return-before-hook patterns**; historical #310 bugs stay fixed) · all `keydown`/timer listeners cleaned up (RuntimeEngine, use-shortcuts, MobileNavDrawer, StoriesBar, ProfileNote) · StoriesBar interval race fix intact (idempotent tick clamp) · sanitizer hardening + tests · JSON.parse/storage guards · auth race generations · API retry discipline (writes never auto-retried, full jitter) · offline queue dead-letter + owner scoping · brain-share CAS fail-closed + honest failure copy · security headers complete in production · rate limiter fail-closed doctrine · JSON 404 for unknown API paths · graceful shutdown + non-fatal unhandled-rejection policy · error boundary without redirect loops · vote privacy (vote analytics paused, `X-Feed-Cache` never carries identities, voter histories never shipped) · Supabase-only identity invariant · containment tests pinning disabled XP/reputation/comment-vote surfaces.

---

## PHASE 3 — RESEARCH-BACKED ADVANCEMENT & UPGRADE PLAN

### 3.1 Benchmarking anchors

- **Error budgets & fail-closed auth** (Google SRE): the tree's "never fake success, fail closed" posture already matches; the gap is *operational telemetry* (L-1, and per-route latency/error budgets — see E2).
- **Variable-ratio reward schedules** (behavioral psychology, hooked-model literature): the restored 80/15/4/1 vote reward is the canonical "intermittent reinforcement" lever; measurable as votes/session and D7 retention.
- **Double-submission prevention** (WCAG 2.2 "Enough Time"/status affordance + Nielsen error-prevention): disabled-while-pending is table stakes for mutations (M-1, M-3).
- **CSP Level 3 style nonisons** (web.dev/OWASP): migrate `style-src` off `'unsafe-inline'` via hashes/nonces (M-2).
- **Full-jitter backoff** (AWS Architecture Blog, "Exponential Backoff and Jitter"): already implemented in `computeBackoffMs` — verified.

### 3.2 Controlled experimentation plan

| Exp | Baseline (current) | Change | Hypothesis | Primary metrics | Guardrails |
|-----|-------------------|--------|------------|-----------------|------------|
| **E1 Vote variable-reward** | Flat haptic on all votes (pre-fix state) | Restored 80/15/4/1 roll + finger-origin confetti (implemented; gated rollout) | +10–18% votes/session, +5–9% D7 | votes/session, D7, vote-error rate | Reduced-motion suppression rate; crash-free sessions |
| **E2 Feed latency budget** | Cache-free personalized feed (privacy redesign) | Server-side p50/p95 instrumentation per feed path + candidate-page precomputation snapshot (server-owned, per TSRG doctrine) | p95 < 400 ms for served pages | p50/p95 latency, 5xx rate | Never reintroduce shared personalization caches; snapshot must not carry voter identities |
| **E3 Composer friction** | Multi-field composer, no autosave draft | Draft autosave + one-tap resume (labelled local) | +8–12% composer completion | completion rate, time-to-publish, abandonment | Unsaved-work guard must keep working (composer-unsaved-work tests) |
| **E4 Mutation affordances** | Mixed (PostCreator guarded; Circle admin not) | Universal busy-state + optimistic-lock pattern on all mutations (M-1, M-3) | −30% duplicate-mutation toasts, −20% "did that work?" support signals | duplicate write rate, error-toast rate | Accessibility: `aria-busy`, focus management |
| **E5 Destructive-op confirmation** | Transfer Stewardship one-click | Inline confirm step (typed or hold-to-confirm) | ~0 accidental transfers | reversal/undo rate, task time | Admin task-time guardrail (< 3 s overhead) |
| **E6 Onboarding value moment** | Multi-step flow | Time-to-first-brain instrumentation + progressive disclosure variant | +10% onboarding completion | completion, time-to-first-brain | No dark patterns; skip remains first-class |
| **E7 Style CSP migration** | `style-src 'unsafe-inline'` | Hash/nonce-based style CSP behind a report-only header first | 0 style regressions, CSP violations → 0 | CSP report volume, render diffs | Report-only ≥ 1 release before enforce |

### 3.3 Prioritized execution roadmap

**P0 — Privacy & secrets (this week; needs owner confirmation before destructive steps)**
1. Owner data-retention review of `upload/` (H-1). If confirmed non-essential: remove from tree, add `upload/` to `.gitignore`, and schedule a history purge; rotate anything in the 121 KB paste that resolves to live credentials. *Awaiting confirmation per execution rules — no deletions made.*
2. Sweep the published GitHub history for the same artifacts before the next public push.

**P1 — Correctness & trust (next sprint)**
3. M-1: in-flight guards + `aria-busy` on all six CircleRootAdmin mutations; make each refresh idempotent after failure.
4. M-3: pending affordance on comment Post buttons (guard already exists).
5. L-1: demote routine fail-closed 503s to structured warn/info with stable `code` fields; keep genuine 5xx as errors.
6. L-2: stamp `build-version` from `git rev-parse --short HEAD` at build time (small esbuild/vite plugin or CI sed).

**P2 — Security depth**
7. M-2: CSP style nonce/hash migration behind `Content-Security-Policy-Report-Only` (E7), enforce after a clean release.

**P3 — Unlock gated value loops (owner-approval-gated; per AGENTS.md acceptance criteria)**
8. Run the documented two-account acceptance suites (visibility, blocks, moderation, concurrent writers) for shared posts → following → weighted votes → comments, flipping **one interlock per verified surface** — source literals, never env overrides. Each flip is its own PR with the PostgreSQL 17 concurrency + backup/restore gates.
9. Points/XP un-pause decision (product) once reputation/vote-bonus containment can be lifted with the same evidence.

**P4 — UX debt & performance**
10. L-3: remove or wire BrainDrawer Settings dead controls (recommend removal until real settings exist — placeholder switches violate the no-fake-features rule).
11. E2 instrumentation, E3 composer autosave, E6 onboarding measurements.
12. Bundle budget enforcement in CI (largest chunk today: react-vendor 220 KB / radix-shell 113 KB; keep Lighthouse TBT at 0 through the changes).

**Not recommended (would violate product/security invariants):** reintroducing any shared personalization cache in the feed path; shipping voter histories or ranking vectors to the client; letting env flags override source interlocks; client-side authority on owner IDs, scores, or permissions.

---

### Appendix — verification commands run this session

- `npm test` → 340 files / 1,653 tests pass · `npm run lint` (eslint + tsc) clean · `npm run security:audit` → 0 vulnerabilities · `npm run build` green
- `npx tsx scripts/feature-smoke-test.ts` (prod) 38/38 · `.outer.ts` (prod) 36/36 · both green in dev mode with 2 honest mode-skips each
- `node scripts/backend-stress.mjs` (dev) 26/26 incl. burst phases
- Live probes: production security headers, `/api/ready` contract, fail-closed limiter behavior, JSON 404 contract
- Automated sweeps: hooks-order heuristic (0 findings), innerHTML audit (1 sanitized sink), storage/JSON.parse audit, timer/listener cleanup audit, async-onClick inventory (13 sites, 1 unguarded cluster)

*End of audit. No code, configuration, or repository content was modified in producing this document (this file is the only addition). Awaiting owner confirmation before any destructive remediation (P0 #1) or code edits.*
