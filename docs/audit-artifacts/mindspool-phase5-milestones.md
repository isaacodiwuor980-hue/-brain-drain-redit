# MindSpool Phase 5 — proposed milestones and release gates

**Status:** Phase 6 M1 local hardening and the approved M2 core-flow fixes are implemented with local regression coverage, including signed-out/public `brainId` routing. Live/browser validation, including owner deep-link opening, remains open; production sign-off is blocked. No database migration, cloud service, paid service, or deployment configuration was changed. See the Phase 6 readiness checkpoint for current evidence and release blockers.

Finding IDs refer to `docs/audit-artifacts/mindspool-phase1-findings-2026-12-17.md`. Every acceptance test below is **proposed**, not a claim that it has run. Persona impact remains **SIMULATED**; live browser, two-account, device, network, and production behavior remains **UNKNOWN** until tested.

## Execution constraints

1. Work one milestone at a time, only after the relevant approval; after each milestone report code changes, test output, and remaining breakage, then wait for the next approval.
2. The original request asks for a separate branch per milestone. This Arena session is fixed to `arena/10f21561-brain-drain-redit` and does not permit switching, creating, or pushing another branch. I will therefore not create a milestone branch in this session. A separate-branch workflow requires a new session/branch outside this fixed-branch constraint.
3. Ask before deleting data, changing the database, adding paid services, or deploying. No such action is authorized by this plan.
4. Do not enable dormant shared comments, Stories, Habits, or other gated surfaces merely to make a test pass.

## M1 — Crashes, security, and data loss

**Objective:** establish owner/visibility isolation and safe account transitions before adding features.

### Tasks and finding IDs

- Define a local-record policy for owner, public visibility, legacy/unowned records, and account switching. Cover **P1-02, P1-03, P1-04, P1-05, P1-15**.
- Replace or guard raw cached-post/Brain/node reads and reaction mutations; include owner in Brain-run resume state. Cover **P1-02, P1-03, P1-04, P1-05, P1-15**.
- Scope or clear recent searches on logout/account transition and validate stored shape. Cover **P1-06**.
- Make local analytics consent/retention account-aware and remove raw search values where possible. Cover **P1-09**.
- Make error recovery perform the stated navigation and reliably signal the bug modal. Cover **P1-10**.
- Keep shared comments gated. Add parent-visibility tests and projection hardening tests for **P1-07 and P1-08**, but do not enable the feature in this milestone without separate approval.

### Proposed acceptance tests

- **AT-M1-01:** With two accounts and a foreign cached post/Brain/node, no read, resume, collection, reaction, or Skills extraction path exposes or mutates the foreign record.
- **AT-M1-02:** Account switching cannot reuse another account’s Brain-run resume state or recent searches; logout clears or isolates the intended local data.
- **AT-M1-03:** Malformed recent-search storage produces a controlled empty state/error, not an uncaught render failure.
- **AT-M1-04:** Local analytics respects explicit consent, does not retain raw search text in the prohibited fields, and clearing/retention behavior is tested across account transitions.
- **AT-M1-05:** A second route error performs the actual recovery action and opens the intended recovery surface.
- **AT-M1-06:** A mocked private parent post cannot be read through the comment route while the shared-comments gate is closed; enabling requires a separate approved test.
- **AT-M1-07:** Mocked Expert/Story rows that violate public/verified/unexpired predicates are rejected or filtered before projection.

### Risks

- Tightening owner checks may make legacy or unowned records inaccessible; any migration or deletion requires an explicit data decision and user approval.
- Local cache changes can affect existing drafts and saved collections; export/backup semantics must be understood before changing storage.
- Server-side authorization and RLS still require live two-account verification; a client-side guard is not proof of security.
- No real browser or configured two-account environment was available in Phase 1, so these tests remain to be executed.

## M2 — Core flow and onboarding

**Objective:** make the first-run, create/open, and completion paths work without weakening M1’s ownership policy.

### Tasks and finding IDs

- Repair the Library/create/open route and all associated deep links together. Cover **P1-01 and P1-14**.
- Make the first-run tour’s Get started/Skip and sample actions lead to deliberate, working guest/signup experiences. Cover **P1-16**.
- Implement the onboarding done state, completion destination, and deliberate Back behavior; replace misleading full-page navigation where appropriate. Cover **P1-11 and P1-17**.
- Route CreateMenu through the unsaved-changes gate and preserve Brain IDs in discovery/open links. Cover **P1-14**.

### Proposed acceptance tests

- **AT-M2-01:** A first-time guest can choose the sample action and reach a working sample Brain without being returned to sign-in.
- **AT-M2-02:** Get started and Skip intro each produce an explicit, tested guest or signup path; no silent loop or dead end remains.
- **AT-M2-03:** Create Brain and Open Brain work from CreateMenu, HomeFeed, DiscoverRail, Messages, and command-palette entry points, including `create=brain` and `brainId` deep links.
- **AT-M2-04:** An unsaved-changes prompt cannot be bypassed through CreateMenu or other programmatic navigation.
- **AT-M2-05:** Onboarding with initial `done` state and onboarding finishing the final step both render a completion destination; Back controls perform their stated action.
- **AT-M2-06:** The public Brain library still works and no private/local Brain becomes publicly visible as a result of the route repair.

### Risks

- Enabling the full Library without owner/public scoping could expose private Brains; M1’s policy is a prerequisite.
- Sample data must have an explicit owner and must not overwrite real user data.
- Deep-link changes can affect existing bookmarks and notification/message links; regression coverage is required.
- Rendered browser behavior is still **UNKNOWN** until a browser run is available.

## M3 — Performance, design, and accessibility

**Objective:** establish a measured mobile/accessibility baseline before optimizing or redesigning.

### Tasks and finding IDs

- Repair clickable `div` cards/rows and nested Button/anchor semantics. Cover **P1-12**.
- Profile first load, route transitions, feed rendering, Brain editing, and mobile memory/network behavior. No new performance finding ID is assigned until a measurement supports it; current performance impact is **UNKNOWN**.
- Review responsive layouts, touch targets, focus order, zoom/reflow, and error/empty states on small screens.
- Apply only measurements-backed bundle/route-loading improvements after the baseline exists.

### Proposed acceptance tests

- **AT-M3-01:** All primary cards/rows and navigation controls are operable by keyboard with accessible names and visible focus; no nested interactive controls remain in the audited paths.
- **AT-M3-02:** Mobile drawer open/close, Escape, focus containment/restoration, and body-scroll locking pass in a real browser; screen-reader and zoom/reflow checks are recorded.
- **AT-M3-03:** A documented same-device/same-network benchmark records first-load and key interaction timings on slow-network and low-end-device profiles; any optimization has a before/after result.
- **AT-M3-04:** Small-screen layouts preserve core actions without horizontal overflow or inaccessible controls; real-human accessibility feedback is collected in Phase 7.

### Risks

- Bundle size is not proof of user-perceived slowness; premature optimization can add complexity without improving the experience.
- Accessibility fixes require real browser/assistive-technology validation, not only source inspection.
- No Chromium executable or low-end device profile was available in Phase 1; performance and AT results remain **UNKNOWN**.

## M4 — Competitor-beating features

**Objective:** after M1–M3 are accepted, deliver one differentiated, testable vertical slice rather than copying competitor feature lists.

### Proposed slice: owner-safe portable knowledge

Build a guided **export and explicitly authorized public-sharing flow** for a local Brain, using the existing local-export/public-library concepts as a starting point. This is a **SIMULATED product hypothesis**, not a claim that MindSpool already beats Reddit, Quora, Discord, Stack Overflow, or Notion.

### Tasks and finding IDs

- Define exactly which active-owner local records are included, excluded, and labeled as not a complete backup. Relevant existing evidence: **P1-01, P1-02, P1-03**.
- Require explicit owner authorization and public visibility before creating a share link; do not expose private/local records. Relevant existing evidence: **P1-02, P1-03, P1-08**.
- Add a clear onboarding/help path explaining local versus cloud data and export limitations.
- Measure task success and trust with the personas before claiming a competitor advantage; no paid service or database change is included without approval.

### Proposed acceptance tests

- **AT-M4-01:** Export contains only the active account’s explicitly included local records and accurately lists exclusions; foreign and unowned legacy records are absent.
- **AT-M4-02:** A second account cannot create or open a share for a private Brain; only an explicitly public, owner-authorized Brain is shareable.
- **AT-M4-03:** The export/share flow works on the intended mobile and slow-network profiles without losing the original local data.
- **AT-M4-04:** A persona test records whether users understand portability and trust; no competitor-beating claim is made without that evidence.

### Risks

- Export and sharing are privacy-sensitive and can create data-loss or disclosure incidents if scoped incorrectly.
- Cloud sharing, database changes, or paid storage would require separate approval and live authorization tests.
- “Competitor-beating” is not measurable from feature checklists alone; it requires task-success and trust evidence.

## M5 — Release readiness

**Objective:** prove the deployed configuration and the complete release path, not merely the development server.

### Tasks and finding IDs

- Resolve **P1-13** by configuring/verifying the shared production rate-limit store or an explicitly approved safe fallback; retest unknown API routes and readiness.
- Recheck all open M1/M2 findings and intentional release gates; ensure **P1-07/P1-08** are resolved before any related shared surface is enabled.
- Run full Vitest, lint/typecheck, production build, browser E2E, accessibility, performance, and two-account live Auth/Supabase/Redis tests.
- Verify production security headers, API error behavior, migrations, backup/restore, and the actual readiness dependencies. Do not deploy without approval.
- Update release documentation and identify remaining human-testing needs.

### Proposed acceptance tests

- **AT-M5-01:** Full automated suite, lint/typecheck, and production build pass on the exact release candidate; output is recorded.
- **AT-M5-02:** Browser E2E actually executes (not merely lists tests), including first-run guest, create/open, saved data, messages, settings, and unknown routes.
- **AT-M5-03:** Two live accounts verify owner isolation, private/public visibility, reactions, comments/stories gates, and account switching against Auth/Supabase/Redis.
- **AT-M5-04:** `/api/ready` checks real dependencies rather than reporting skipped checks as healthy; unknown API routes have the intended documented JSON behavior under the production limiter.
- **AT-M5-05:** Backup/restore and migration behavior are verified in an approved environment; no production deployment or database mutation occurs without approval.
- **AT-M5-06:** Release sign-off lists every unresolved finding and remaining **UNKNOWN**, with no claim of production readiness based only on skipped/local checks.

### Risks

- Phase 1 readiness reported Auth, Supabase, and Redis as `skipped`; this is not evidence of live dependency health.
- Browser E2E was not executed because no browser executable was available; production and two-account behavior remain **UNKNOWN**.
- Live schema/migration state, production limiter behavior, and deployment configuration must be verified before release.
- A release candidate may expose unresolved privacy or data-loss risks if M1/M2 are waived.

## Phase 5 stop / Phase 6 checkpoint

Phase 6 M1 local source hardening and the approved M2 core-flow fixes have been implemented with regression coverage; the full local Vitest, lint/typecheck, and production-build gates pass. Signed-out/public `brainId` routing now has local regressions; owner deep-link opening remains subject to browser acceptance. Live browser, two-account, dependency, performance, and deployment acceptance also remain open as documented in [the Phase 6 readiness checkpoint](./mindspool-phase6-production-readiness.md). No milestone branch, database migration, paid service, or deployment has been performed.
