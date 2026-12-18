# Deep revision — 18 December 2026

Scope: everything previously recorded for the Facebook-parity work (blueprint §0–§10,
Phases 0–7, `CHANGELOG.md` [Unreleased]) plus the shared local-data rails. This is a
working document: it records the audit, the plan, and what was actually fixed.

## 1. Audit findings (each one is code-backed, not speculation)

### A. Blueprint §4.4 badge authority — the gender-audience mirror defect (real, user-visible)

Sign-up collects a **gender audience** ("Who can see your gender?" → `only_me` by
default). It is stored as `personalDetails.genderVisibility`.
The Edit-profile accordion and the Profile "About" page read the audience from
`personalDetails.visibility.gender` only (`audienceFor`). Result: a new account that
chose **Only me** at sign-up opens Edit profile and Profile and sees **Public**.

Root cause: two keys for one decision (blueprint §4.1's exact defect class).
- `auth/SignupWizard.tsx:85` default `only_me`
- `lib/pending-signup.ts:124-126` writes `personalDetails.genderVisibility`
- `api-server/src/routes/me.ts:56` accepts `genderVisibility`
- `lib/profile-patch.ts:229` `audienceFor` reads only `visibility[key]`
- `profile/EditProfileModal.tsx:284` and `pages/ProfilePage.tsx:470` call `audienceFor(..., "gender")`

Fix: make `visibility.gender` the single storage key. `buildSignupProfilePatch`
writes `visibility.gender` (merged into existing visibility) and no longer writes the
duplicate key; `audienceFor` falls back to `genderVisibility` only for rows already
stored by the old wizard, so no existing account loses its setting. The API schema keeps
accepting the legacy key for old clients but the sign-up path stops emitting it.

### B. `buildProfilePatch` lets invalid nested values reach the strict API schema (real, save fails)

The docstring says "Nested objects are filtered too, so a stale client cannot smuggle an
unrecognised key that would fail `.strict()`". Probed:
- `personalDetails.work: [{ title, salary }]` survives the sanitizer → `ProfilePatchSchema` rejects the whole PATCH (`success: false`) — one stray key loses an entire profile edit.
- `personalDetails.visibility: { gender: "friends" }` survives → schema rejects.
- `personalDetails.gender` of 45 chars survives → schema rejects (`max(40)`).

Fix: sanitize each nested shape in `buildProfilePatch` — `work`/`education` rows to their
exact allowed keys, `visibility` to the closed `public | only_me` vocabulary, scalar
length caps mirroring `ProfilePatchSchema`. Pin with the probe cases.

### C. Owner-scoped clear still misses four owned stores (real, "clear" leaves data)

`lib/local-data-export.ts` and `idb.clearOwnedLocalData` were extended in Phase 0 with
the parity stores, but the inventory shows four more stores where rows carry an explicit
owner field and are never cleared by "Clear local browser data":
- `branches` — owner is the parent brain's `localOwnerId` (not a field on the branch).
- `skills` — no owner field at all; `SkillEntry` has `reviewerId` only.
- `realtime_sessions` — `hostUserId` is the owner.
- `library_entries` — `curatedBy` is the owner.

Fix: extend `clearOwnedLocalData` with the exact semantic for each:
- `realtime_sessions`: `record.hostUserId === ownerId`
- `library_entries`: `record.curatedBy === ownerId`
- `branches`: delete a branch only when its parent brain is in the cleared set (same rule as `nodes`)
- `skills`: delete a skill only when `createSkill` stamped `localOwnerId` — so add
  `localOwnerId` to `SkillEntry` and have the writer stamp it. Rows without the field
  are legacy/unowned and are retained.
Also extend `LOCAL_EXPORT_STORES`? No — export is explicitly "supported records only" and
is tested for that exact list. Keep export unchanged, and say so in the copy (it already
says "selected").

### D. Saved-posts module store race (real, a save can vanish)
`loadSavedPosts` (effect-driven, starts on mount) and `toggleSavedPost` share module
state. If a load is in flight when the user toggles a bookmark, the load's later
`emit({ items })` overwrites the optimistic update, and the page shows the earlier list.
`activeLoadKey` guards only against a newer load, not against a toggle.

Fix: give the store a monotonically increasing mutation version; a load started before
the latest mutation must not emit stale items (or must re-read before emitting).

### E. Save budget — `LOAD key` blocks a legitimately-changed legacy set
`loadSavedPosts` keys on `ownerId|sorted legacy ids`; a remove of a legacy id changes the
key and re-runs, which is fine (the marker stops re-import). No change needed beyond D.

### F. Copy/consistency defects in the parity surfaces
- `validateProfileDraft` enforces bio ≤ 250, the editor caps input at 250, the API accepts
  1000. Three different limits for one field. Align the API to 250 (this repo owns the
  schema and the test fixtures pin the API contract) so a 400 can never be produced by a
  client that honours the editor.
- The blueprint/CHANGELOG/PROGRESS recorded "30 written stores" and "10 multi-writer
  stores"; the guard's actual registry is **29 written / 11 multi-writer / 21 never
  written** and "six stores" in the §8 prose is wrong. Fix the docs to the code.
- `README`/blueprint §10 says the export excludes "unlisted stores" — accurate.

### G. Sign-up handoff on the confirmed-email path clears before the PATCH succeeds
`auth/AuthContext.tsx` does `clearPendingSignup()` **before** `api.request(...)`. If the
PATCH throws (network blip), the wizard's birthday/gender/phone are gone forever and the
toast tells the user to re-enter them in Edit profile.

Fix: clear the stash only after the PATCH is confirmed; on failure leave it so a retry
(or the next sign-in for that address) applies it. The email-keyed read already prevents
cross-account leakage.

## 2. What I will do (this turn)

1. **Gender audience single key** (`lib/profile-patch.ts`, `lib/pending-signup.ts`,
   `profile/EditProfileModal.tsx`, `pages/ProfilePage.tsx`, wizard/type docs) + tests:
   `audienceFor` falls back to legacy `genderVisibility`; sign-up writes
   `visibility.gender`; editing gender audience writes the same key; the profile page and
   edit modal both show **Only me** for a fresh `only_me` account.
2. **Sanitizer hardening** (`lib/profile-patch.ts`) + tests for `work`/`education` row
   keys, `visibility` vocabulary, scalar caps; pin that `buildProfilePatch` output always
   passes `ProfilePatchSchema` for the shapes the editor produces.
3. **Clear completeness** (`lib/db.ts` `clearOwnedLocalData`, `lib/types.ts`
   `SkillEntry.localOwnerId`, `hooks/use-skills.ts` stamp) + tests for
   `branches`/`skills`/`realtime_sessions`/`library_entries`, plus an explicit note that
   ownerless `topics`/`leaderboards`/`checkins`/`library_entries` follow the documented
   no-owner rule. Guard registry stays valid because no new writer module appears.
4. **Saved-posts race** (`hooks/use-saved-posts.ts`) + a test that a load in flight
   cannot overwrite a toggle.
5. **Bio limit aligned** to 250 in `api-server/src/routes/me.ts` + schema test, keeping
   the editor/validator/API in one agreement.
6. **Pending-sign-up clear-on-success** (`auth/AuthContext.tsx`) + a test through the
   provider (or the smallest seam that pins it).
7. **Docs**: correct the store counts in CHANGELOG/PROGRESS/blueprint; add the fixes to
   the dated CHANGELOG section and PROGRESS; update blueprint §4.4/§10 where the audit
   changed the statement.

Explicitly **not** doing: any gate change, migration, SQL, Supabase/Netlify action,
Facebook branding, new store, or a second editor/role vocabulary.

## 3. Outcome

All six items from §2 landed. Verification below.

| # | Fix | Files | Tests |
| - | --- | ----- | ----- |
| A | Gender audience uses `visibility.gender`; `audienceFor` falls back to the legacy `genderVisibility`; `buildSignupProfilePatch` writes and is pinned to the canonical key only; next save migrates a legacy document | `lib/profile-patch.ts`, `lib/pending-signup.ts`, `lib/types.ts`, `api-server/src/routes/me.ts` | `lib/pending-signup.test.ts` (§ wizard→audienceFor end-to-end), `lib/profile-patch.test.ts` |
| B | `buildProfilePatch` strips unknown nested keys in `work`/`education` rows, closes `visibility` to `public|only_me`, caps scalars; `PROFILE_BIO_MAX` shared by editor, validator, API | `lib/profile-patch.ts`, `profile/EditProfileModal.tsx`, `api-server/src/routes/me.ts` | `lib/profile-patch.test.ts` (sanitizer + caps + schema-valid document), `me.patch-schema.test.ts` |
| C | `clearOwnedLocalData` covers `branches` (by owned parent Brain), `skills` (new `localOwnerId`, stamped from the source Brain), `realtime_sessions` (`hostUserId`), `library_entries` (`curatedBy`) | `lib/db.ts`, `lib/types.ts`, `hooks/use-skills.ts` | `lib/db.brain-transaction.test.ts` (other-account + orphan + legacy rows survive) |
| D | Saved-posts store: store revision invalidates in-flight loads after a toggle/remove | `hooks/use-saved-posts.ts` | `hooks/use-saved-posts.test.ts` (2 race cases, verified failing without the fix) |
| F | Bio limit 250 everywhere; docs corrected to the real registry counts (29 written / 21 never / 11 multi-writer) | `api-server/src/routes/me.ts`, `CHANGELOG.md`, `PROGRESS.md`, `docs/FB_PARITY_BLUEPRINT.md` | `api-server/src/routes/me.patch-schema.test.ts` |
| G | Deferred sign-up stash cleared only after the PATCH confirms; fill-missing-only on retry | `auth/AuthContext.tsx`, `lib/pending-signup.ts` | `auth/AuthContext.race.test.tsx` (fail→stash survives; success→cleared, canonical key), `lib/pending-signup.test.ts` |
| — | Editor Family field advertised parents/children but only rendered spouse/siblings | `profile/EditProfileModal.tsx` | existing modal tests |

Gates on the finished tree: `npx eslint .` clean, `npm run typecheck` clean,
`npx vitest run` **353 files / 1776 tests passed** (was 1758), `npm run build` clean,
`npm run security:audit` 0 vulnerabilities. `npm run test:e2e` was not run here.
No gate, migration, SQL, deployment or connected Supabase setting was touched.
The `lib/idb-single-writer.guard.test.ts` registry still holds (no new writer module was
introduced; `skills` was already a registered multi-writer store).

Remaining §10 gaps are unchanged: cross-device saved posts (no server bookmark column),
per-field audience *enforcement* against another viewer (no public profile lookup),
shared Circles and shared Circle settings (gates frozen), phone verification (no SMS
provider), Circle rules / badge assignment / feature toggles (need reviewed tables).
