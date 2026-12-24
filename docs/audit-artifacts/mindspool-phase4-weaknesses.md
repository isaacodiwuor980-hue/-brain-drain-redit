# MindSpool Phase 4 — weakness register and ranking

**Status:** Audit artifact only. No fixes or Phase 6 work have started.

## Rating rules

- **Evidence label:** every problem below is **VERIFIED in code** unless explicitly noted. Real-world exploitability, user impact, and browser behavior are **UNKNOWN** unless a runtime result is stated.
- **Severity (1–5):** a prioritization judgment, **SIMULATED**, not a measured incident rate. 5 = potential critical security/data-loss or complete core-flow failure; 4 = major flow/trust/accessibility/operational risk; 3 = meaningful UX or constrained-risk issue; 2 = recovery/polish issue; 1 = cosmetic issue.
- **Effort (S/M/L):** **SIMULATED** engineering estimate. S = localized change and tests; M = multiple components/policies plus regression coverage; L = cross-cutting architecture, live account/cloud validation, or release work.
- **Affected users:** persona mappings are **SIMULATED**, not observed user segments.
- **Ranking:** impact-versus-effort considers severity, current reachability, and effort. It is a proposed order, not a quantitative risk score. Gated/dormant surfaces are ranked below immediately reachable core-flow failures even when their severity would be high if enabled.

## One weakness table

| Rank | ID | Problem | Evidence label | Affected users (SIMULATED) | Severity | Effort | Proposed fix |
|---:|---|---|---|---|---:|---|---|
| 1 | **P1-16** | First-run tour completion does not create a guest; sample flag is stranded by the unreachable Dashboard/Library fallback. | **VERIFIED code; browser impact UNKNOWN** | First-time; frustrated; non-technical | 5 | M | Make the primary tour action explicitly create a guest or open a working sample; connect the flag to a reachable owner-checked sample/library view; test guest and signed-up paths. |
| 2 | **P1-01** | `/library` always renders `PublicBrainLibrary`; full Library/create/open workflows are unreachable. | **VERIFIED code; browser impact UNKNOWN** | First-time; power; paying customer; frustrated | 5 | M | Restore the full Library behind an explicit visibility/owner policy or update every create/open entry point together; do not merely flip the fallback. |
| 3 | **P1-17** | Server-backed onboarding never renders its `done` phase; initial completed state can remain on loading and final advance has no route callback. | **VERIFIED code; live server state UNKNOWN** | First-time; non-technical; accessibility needs | 4 | S | Implement an explicit done state and completion destination/callback; add initial-done and final-advance tests. |
| 4 | **P1-03** | PostCard/BrainChatRuntime read Brains and nodes by ID without owner authorization; resume state is keyed only by Brain ID. | **VERIFIED code; cross-account exposure UNKNOWN** | Power; privacy-conscious; frustrated | 5 | M | Use the owner-checked Brain loader or add authorization before both reads; include owner in resume state; test account switching and foreign records. |
| 5 | **P1-02** | Saved migration and collection rendering read cached posts by ID without owner/visibility predicates. | **VERIFIED code; two-account impact UNKNOWN** | Power; paying customer; frustrated | 5 | M | Define private-versus-public cache policy; guard migration and collection reads; add a foreign-post two-account regression test. |
| 6 | **P1-15** | Social reactions read, toggle, and write cached posts without owner/visibility checks; optimistic updates span post queries. | **VERIFIED code; server authorization UNKNOWN** | Power; privacy-conscious; frustrated | 5 | M | Apply an explicit public/private policy before optimistic and persistent mutation; scope updates to active owner; test foreign-post reactions and server auth. |
| 7 | **P1-06** | Recent searches use a browser-wide key, survive logout, and are parsed without shape validation. | **VERIFIED code; exposure/crash UNKNOWN** | Power; non-technical; privacy-conscious | 4 | S | Scope or clear recents on account transitions; validate an array of bounded strings; test logout, account switching, and malformed storage. |
| 8 | **P1-04** | Skills reads all local skills and raw Brain/node records without active-owner checks. | **VERIFIED code; publication disabled; cloud disclosure UNKNOWN** | Power; privacy-conscious | 4 | M | Namespace Skills by owner and use an owner-checked Brain loader for extraction; add foreign-record tests before enabling publishing. |
| 9 | **P1-09** | Local analytics defaults on for missing legacy settings, is browser-wide, and retains raw search data locally. | **VERIFIED code; cloud ingestion blocked/`UNKNOWN` retention impact** | Paying customer; privacy-conscious; power | 4 | M | Make consent account-scoped and explicit; remove raw query/route values where possible; define retention/clearing and test across accounts. |
| 10 | **P1-14** | CreateMenu bypasses the unsaved-changes gate; DiscoverRail omits Brain IDs from deep links. | **VERIFIED code; browser flow UNKNOWN** | Power; non-technical; accessibility needs | 4 | S | Route programmatic navigation through the same gate; preserve the intended Brain ID and add navigation integration tests. |
| 11 | **P1-12** | Clickable `div` cards/rows and nested Button/anchor markup lack consistent keyboard/link semantics. | **VERIFIED code; accessibility-tree impact UNKNOWN** | Accessibility needs; cheap phone; non-technical | 4 | M | Use native links/buttons or complete keyboard/focus/accessible-name patterns; run browser and assistive-technology tests. |
| 12 | **P1-13** | An unconfigured production fail-closed limiter can return `503` before the JSON unknown-route `404`. | **VERIFIED code; production response UNKNOWN** | Paying customer; power; release operators | 4 | M | Configure and verify the shared production rate-limit store or define an explicit safe fallback; retest readiness and unknown API routes before deployment. |
| 13 | **P1-07** | Comment list does not establish parent-post visibility before reading comments; shared comments are currently gated off. | **VERIFIED code; dormant release blocker; no active leak claimed** | Power; privacy-conscious; community users | 5 if enabled | L | Enforce parent visibility/ownership/membership/block policy in route or database function; add private-parent two-account tests before enabling. |
| 14 | **P1-08** | Public Expert and Story list handlers do not revalidate every returned row against the requested public/verified/unexpired predicates. | **VERIFIED defense-in-depth gap; disclosure UNKNOWN** | Paying customer; privacy-conscious | 4 | M | Revalidate/filter projected rows after privileged reads; add mocked upstream rows that violate the requested predicates. |
| 15 | **P1-05** | RealtimeSessionView reads a referenced Brain/nodes without checking Brain ownership; current banner is DEV-only/empty-Brain path. | **VERIFIED code; current production reachability UNKNOWN** | Power; privacy-conscious | 3 | M | Authorize the referenced Brain independently of session membership or omit it unless the same owner can read it; test legacy/non-DEV paths. |
| 16 | **P1-11** | Several onboarding Back callbacks are no-ops; Personality uses full-page navigation. | **VERIFIED code; browser flow UNKNOWN** | Non-technical; first-time; accessibility needs | 3 | S | Implement deliberate previous-step behavior or remove misleading Back controls; use SPA navigation and preserve state; test the flow. |
| 17 | **P1-10** | Error recovery says it returns home without navigating; bug-modal flag is read only on mount. | **VERIFIED code; browser recovery UNKNOWN** | All users, especially frustrated users | 2 | S | Perform the actual recovery navigation and signal the modal through an explicit event/state path; test the second-error path in a browser. |

## Top 10, bluntly

1. **P1-16:** A new user can be sent back to sign-in after finishing the tour instead of getting the promised guest experience.
2. **P1-01:** The Library/create/open buttons lead to a screen that does not provide the intended workflow.
3. **P1-17:** Finished onboarding can leave a spinner or empty stepper instead of a completion screen.
4. **P1-03:** Brain-run code has no owner check at the Brain/node read seam; this must be proven isolated before release.
5. **P1-02:** Saved migration/collection code has no owner/visibility check on cached-post snapshots.
6. **P1-15:** Reaction code can mutate an unowned cached post in the inspected path; no live cross-account server result is claimed.
7. **P1-06:** Search history survives logout under a browser-wide key and is not shape-validated.
8. **P1-04:** Skills code reads local skills and Brain/node records without active-owner scoping.
9. **P1-09:** Local analytics can retain raw search data under a browser-wide setting.
10. **P1-14:** Create can bypass the unsaved-changes gate, and discovery links lose the Brain ID needed to open the item.

## Blunt priority conclusion

The first release should not be “add more features.” It should make the first-run and Library paths work, then prove owner/visibility isolation at the local read/write seams. **P1-07 is a release blocker only if shared comments are enabled; it is not evidence of a current leak.** All severity, effort, and persona-impact estimates remain **SIMULATED** until browser, two-account, device, and live-service testing.
