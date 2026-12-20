# MindSpool Pain Points & Action Plan (2026-12-19)

Complete inventory of engineering, security, runtime, UX, and release pain points, separated into what is **fixed & CI-verified**, what is **safe future repo-side refactoring**, and what requires **owner-only credentials/approvals**.

---

## Wave 1 — Resolved & CI-Verified on PR #140 (`c87fa72` → HEAD)

| Area | Pain point found | Resolution |
| --- | --- | --- |
| Comment threads | Cycle silent-drop (1,800 comments) & stack overflow at depth 5k–15k | Iterative traversal & explicit cycle handling (`lib/comment-tree.ts`, `6d0a61d`) |
| Voting & merges | Prototype-key crashes (`__proto__`, etc.), negative legacy counts, colliding merge IDs, self-referencing `forked_from_node_id` | Hardened `lib/post-votes.ts` & `lib/branch-merge.ts` (`6d0a61d`) |
| Graph validation | Stack overflow at depth 10k–15k | Iterative colored DFS (`lib/brain-validator.ts`, `6d0a61d`) |
| API memory & cardinality | Route metric map grew unbounded under random IDs (+26.3 MB heap delta) | Path normalization + 250-bucket cap (−70% heap delta, `api-server/src/lib/latency-metrics.ts`, `6d0a61d`) |
| Rate limiter memory | In-memory dev/single-instance bucket map unbounded | Capped at `50,000` with pruning & eviction (`api-server/src/lib/rate-limit.ts`, `6d0a61d`) |
| HTML/URL security | Recursive sanitizer depth risk; `cite` bypass; dotless hosts; backslashes/control chars | Iterative `cleanElement()`, strict `safeUrl()` / `safe-href.ts` (`6d0a61d`, `a71fb43`) |
| Cache & auth safety | Missing `Cache-Control: no-store` on `/api` parser errors, `/api/personality*`, and `requireAuth` errors | Enforced `no-store` everywhere (`api-server/src/app.ts`, `personality.ts`, `middleware/auth.ts`) |
| TSRG performance & paging | O(N² × W) rolling window scans; mid-flight expiry returned `400` instead of `404`; weak page invariants | Incremental `Map` counts (4.1× faster), strict monotonic invariants, opt-in `interleaveSnapshot()` (`6d0a61d`, `8ff777c`) |
| CSP / Cross-browser E2E | Inline `<style>` & report-only `frame-ancestors` broke Firefox/WebKit E2E | Moved keyframes to `index.css`; removed `frame-ancestors` from report-only CSP (`8ff777c`) |
| Cloudflare Workers | Duplicated CSP, HMAC key-import rejection poisoning, whitespace secret bypass, corrupted DO counter, incomplete `.assetsignore` | Shared `buildCsp()`, strict validation, DO recovery, hardened `.assetsignore` + Wrangler CI smoke test (`b9fedad`) |
| Cross-runtime parity | Node/Cloudflare/Netlify drifted on maintenance `503`, `Retry-After`, `CANONICAL_ORIGIN`, XML-escaped `/sitemap.xml`, `205` null body, artifact exclusions, `CSP_FRAME_ANCESTORS` | Aligned `server.ts`, `worker/index.ts`, `netlify/functions/api.mts`, and `scripts/prepare-netlify-site.mjs` (`d0a4adf`) |
| PostgREST client safety | Unfiltered `UPDATE`/`DELETE`/`DELETE-NOT-IN` allowed on empty `match`; `deleteNotIn` failed to escape backslashes before quotes | Added `appendRequiredMatchParams()` + fixed backslash-before-quote escaping (`api-server/src/lib/supabase.ts`, `29f5d60`) |
| Hide/report/search local state | Clicking **Hide Post** left the post visible until refresh; corrupted/non-array `localStorage` JSON crashed `PostCard`, `HomeFeed`, and `SearchPage`; unbounded growth | Added `lib/local-post-prefs.ts` (safe parsing, `Set` lookup, 500-item cap, live `bd:hidden-posts-changed` + cross-tab `storage` sync, strict write check) and wired `PostCard.tsx`, `HomeFeed.tsx`, and `SearchPage.tsx` |
| Static security audit | Verify zero remaining unguarded XSS / tab-nabbing / proposal RLS gaps | Verified 0 unsanitized `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function`, 0 `target="_blank"` without `noopener`, all `window.open` use `noopener,noreferrer`, all SQL proposals have RLS/`search_path`/`REVOKE` |
| Live schema visibility | Unknown exact drift between API, primary, and staging Supabase | Read-only 56-RPC & table matrix in `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-19.md` (`4ba5ae9`) + staging Auth & 8/8 service health baseline (`6ae452e`) |

---

## Wave 2 — Safe Repo-Side Follow-Ups (Status)

- [x] **Consolidate `JSON.parse(error.body)` error-code extraction** — added `parseSupabaseErrorBody()` in `api-server/src/lib/http-errors.ts` (handles string & plain-object bodies, rejects arrays/malformed JSON, never throws) with `http-errors.test.ts`; refactored all **11** duplicate route handlers (`brain-collaboration.ts`, `brain-sync-experiment.ts`, `brains.ts`, `comments.ts`, `discover.ts`, `feed-snapshots.ts`, `mentors.ts`, `messages.ts`, `onboarding.ts`, `stories.ts`, `vote-state-v2.ts`), shrinking `dist/server.cjs` `330.3kb → 328.9kb`.
- [x] **Migrate direct `localStorage`/`sessionStorage` helpers to `safeStorage`** — migrated `Dashboard.tsx`, `RuntimeEngine.tsx`, `pages/HomeFeed.tsx`, `lib/analytics.ts`, `lib/cold-start-content.ts`, `lib/hive-mind.ts`, `auth/AuthContext.tsx`, `hooks/use-mission-reminders.ts`, and `runtime/BrainChatRuntime.tsx` (strict-write callers `lib/local-post-prefs.ts`, `lib/offline-sync.ts`, `ReportBugModal.tsx`, and `lib/supabase-auth.ts` retain explicit error detection by design; added `Array.isArray(saved.pathNodeIds)` guard in `BrainChatRuntime.tsx`).
- [x] **Add automated static RPC contract verifier** — `scripts/verify-api-rpc-contract.mjs` checks all **56** `supabase.rpc(...)` bindings across `api-server/src/routes/*.ts` against `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-19.md` and `supabase/{migrations,proposals}`.
- [x] **Extract pure config modules from large monoliths (wave A)** — extracted `feed/post-creator-config.ts` from `feed/PostCreator.tsx` (re-exporting `CommunityOption` & `QuestionTarget` with zero breaking imports) and `runtime/realtime-session-config.ts` from `runtime/RealtimeSessionView.tsx`.

Remaining optional, non-blocking repo-side backlog:

1. **Further decompose largest frontend monoliths** (dedicated refactor PRs so behavior stays strictly reviewable):
   - `BrainDrawer.tsx` (1,888 LOC) — extract toolbar, panel tabs, and mutation hooks.
   - `lib/db.ts` (1,835 LOC) — split IndexedDB schema/migrations from per-entity CRUD repositories.
   - `feed/PostCreator.tsx` — separate media/attachment picker, draft persistence, and submission state machine.
   - `runtime/RealtimeSessionView.tsx` — separate session lifecycle hooks from UI rendering.
2. **TSRG live ranking calibration (offline only)**: resolve weighted-agreement cold-start discontinuity, provenance-backed domain outcomes, exposure-qualified fairness, and measured velocity **before** wiring `interleaveSnapshot()` to `HomeFeed`.
3. **Product completeness**: moderator UI for `decide_post_moderation_v1`, server-enforced private/public profile visibility, full offline-first account-switch acceptance test matrix, and Android packaging decision (Capacitor vs. native).

---

## Wave 3 — Owner-Controlled External Gates (Mandatory Before Live Launch)

All 9 steps with exact copy-pasteable SQL, Dashboard paths, Wrangler/Netlify commands, and GitHub API payloads live in **`docs/OWNER_EXECUTION_RUNBOOK_2026-12-19.md`**:

1. Revoke `supabase_admin` default ACL grants on both projects (`reemwkxwtchqsjjmtjuh`, `gscuwaoyipuujkbvdefr`).
2. Harden Auth settings (`password_hibp_enabled`, min length, production `site_url`/`uri_allow_list`, `mailer_autoconfirm`, custom SMTP).
3. Reconcile primary (`37` migrations / `52` tables) vs. staging (`83` / `73`) and primary dev branch `main` (`MIGRATIONS_FAILED`).
4. Complete primary-derived encrypted backup & isolated PostgreSQL 17 restore rehearsal (DB + Auth + Storage).
5. Create two dedicated staging test users and run two-account signed-JWT acceptance tests.
6. Set Cloudflare Workers / Netlify secrets and deploy preview (keep all `SUPABASE_*_ENABLED` `"false"` initially).
7. Enable GitHub required status checks on `main` (default branch already verified `main`).
8. Run `scripts/history-sweep-owner.sh` for credential rotation & public history cleanup.
9. Flip DB flags & source-owned release interlocks one feature wave at a time, then mark PR #140 ready (`gh pr ready 140`).
