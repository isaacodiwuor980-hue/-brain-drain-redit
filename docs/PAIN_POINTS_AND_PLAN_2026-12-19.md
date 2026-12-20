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

## Wave 2 — Safe Repo-Side Follow-Up Backlog (Optional, Non-Blocking)

Ordered by engineering ROI (none block deployment readiness):

1. **Decompose largest frontend monoliths** to reduce review friction, chunk coupling, and re-render blast radius:
   - `BrainDrawer.tsx` (1,888 LOC) — extract toolbar, panel tabs, and mutation hooks.
   - `lib/db.ts` (1,835 LOC) — split IndexedDB schema/migrations from per-entity CRUD repositories.
   - `feed/PostCreator.tsx` (1,807 LOC) — separate media/attachment picker, draft persistence, and submission state machine.
   - `runtime/RealtimeSessionView.tsx` (1,140 LOC) — separate session lifecycle hooks from UI rendering.
2. **Finish migrating direct `localStorage`/`sessionStorage` calls to `safeStorage`** in `auth/AuthContext.tsx`, `Dashboard.tsx`, `RuntimeEngine.tsx`, `ReportBugModal.tsx`, `lib/analytics.ts`, `lib/cold-start-content.ts`, `lib/hive-mind.ts`, `lib/offline-sync.ts`, `lib/supabase-auth.ts`, `lib/theme.tsx`, `hooks/use-mission-reminders.ts`, and `runtime/BrainChatRuntime.tsx` (all are already try/catch-wrapped, so this is hygiene/consistency rather than a live crash fix).
3. **Consolidate `JSON.parse(error.body)` helper** in `api-server/src/lib/http-errors.ts` across the 9 route files that duplicate upstream error-code extraction.
4. **Add automated CI check for `api-server` ↔ catalog RPC drift** once primary/staging schemas are reconciled (prevents future `personality_results` vs. `personality_tests` surprises).
5. **TSRG live ranking calibration (offline only)**: resolve weighted-agreement cold-start discontinuity, provenance-backed domain outcomes, exposure-qualified fairness, and measured velocity **before** wiring `interleaveSnapshot()` to `HomeFeed`.
6. **Product completeness**: moderator UI for `decide_post_moderation_v1`, server-enforced private/public profile visibility, full offline-first account-switch acceptance test matrix, and Android packaging decision (Capacitor vs. native).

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
