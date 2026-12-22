# Facebook-Parity Blueprint — Auth, Saved, Edit Profile, Circles

**Status:** Phases 1–9 implemented, then a deep debugging pass (Phase 10) (auth/startup, Saved, Edit profile,
Circles, verification, the gated Circle settings write path, the labelled member
directory, the group overflow menu, and the Circle page itself). Remaining gaps are
listed in §10.
**Author:** engineering review, 2026-12-17
**Scope source:** 25 phone screenshots supplied by the product owner (11 account-creation, 14 group/profile/saved).
**Explicitly out of scope:** the "Google Play services isn't allowed to use mobile data" device-permission toast (owner instruction: ignore device-info screenshots).

---

## 0. The one constraint that shapes everything

`api-server/src/lib/content-release-gates.ts` hard-freezes `sharedCircles: false`,
`sharedPosts: false`, `sharedComments: false`, `following: false`, and nine other
surfaces. The comment above it is unambiguous: _"Environment variables and database
flags cannot override these approvals."_ `README.md` additionally records that primary
and staging schemas differ materially (52 vs 73 tables) and that all 27 database flags
are disabled on both projects.

**Consequence:** every feature below must work with (a) local IndexedDB data,
(b) the existing `/api/me/*` and feed contracts, and (c) visibly disabled/degraded
states where a gate is closed. Nothing here may depend on a new migration being
applied to primary. That rules out "add tables and turn it on" as an approach.

---

## 1. Method

For each screenshot surface:

1. **Locate** the equivalent surface in this repo with `file:line` evidence.
2. **Compare** the data model (what the screen reads/writes) before the pixels.
3. **Classify** each gap as `reuse`, `extend`, `additive-new`, or `do-not-build`.
4. **Name the non-duplication rule** so the next engineer cannot accidentally create
   a second store, second role system, or second save path.

"FB" below means the observable behaviour in the screenshots, not private Meta
internals. Where I infer backend shape I label it **inferred**; where I verified this
repo I label it with a path.

---

## 2. Where each feature lives in Facebook, and what it implies

| FB surface          | FB information architecture                                                                                                                                                                                                                                                        | Backend shape (inferred, standard for this class of product)                                                                                                                      | What it means for us                                                                                                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-up wizard      | Separate top-level route stack: name → birthday → gender → contact → code → terms → email → contacts → friends. No app chrome; one decision per screen; "Find my account" escape hatch.                                                                                            | `auth.users` + a `profiles` row created immediately after the identity row, with DOB/gender as **profile** attributes (not credentials) and a phone verification challenge table. | The wizard is a _profile-bootstrap_ flow, not an auth-mechanism change. Auth stays Supabase; the wizard collects profile fields and consent.                                                                              |
| Saved               | `/saved`: two tabs (**Saved items**, **Collections**), type filter, time buckets (Today / Past Week / Past Month), row = thumb + title + `Type · owner` + overflow.                                                                                                                | Bookmark table `(user_id, object_type, object_id, collection_id, created_at)` with a polymorphic object reference; collections are named, ownable, shareable.                     | We already have `Board` + `Pin` (collections) and `profile.bookmarkedPostIds` (flat save). Two mechanisms, one of them broken (§4.2). Consolidate, don't add a third.                                                     |
| Edit profile        | One long accordion: Intro, Category, Personal details, Links, Communities, Offers, Work, Education, Hobbies, Interests, Travel, Contact info, Badges. Each row: icon, value, pencil. Per-field audience chip (`Public`, `Only me`) and verification chip (`Pending confirmation`). | Single profile document with per-field visibility metadata; contact points are first-class verified records, not strings.                                                         | We have tabs, not accordion; no per-field audience; no work/education/hobbies; contact info is absent. All extendable through existing `jsonb` columns — no DDL (§5).                                                     |
| Group info          | Public/Visible badges with plain-language explanations, description with "See more", row list (Members, Notifications, Events, Photos, History, Settings, Activity log, Change cover photo, Group status), then admin-authored rules.                                              | Group record + membership + settings doc + rules ordered list.                                                                                                                    | Our `Community` type already carries most of this; it has no rules list and no member-facing "group info" screen separate from the feed.                                                                                  |
| Group settings      | Sections: Basic Info (name, description, cover, colour, tags, privacy, hide), Membership (badges), Manage discussion (anonymous posts, post approval ×2, approve edits, sort posts, who can create chats).                                                                         | Settings document, defaults inherited from group type.                                                                                                                            | We have `CircleRootAdmin` with different IA (Active Relay, Content Config, Moderation & Rules, Charter, Member Roles, Recommendation Engine). Re-organise; do not fork a second admin sheet.                              |
| Group badges        | Toggle list mixing **preset roles** (Admin, Moderator) with **free-form member badges** (Socializer, Advisor, Top voice, Username, plus two lower-case custom ones).                                                                                                               | Two distinct concepts rendered identically — a known source of admin confusion.                                                                                                   | We have exactly one role vocabulary (steward/curator/contributor/observer, `lib/types.ts:715`). Do **not** add a parallel one; if badges are wanted they must be explicitly non-authority.                                |
| Group roles         | "Standard roles — have preset responsibilities that can't be customized": Admin 3, Moderator 3. The custom badges do not appear.                                                                                                                                                   | Roles are a closed enum with capability grants.                                                                                                                                   | Confirms the model: roles = authority, badges = recognition.                                                                                                                                                              |
| Tags picker         | Curated taxonomy, icon per chip, hard cap 2, discovery copy, "members will be notified if you change them".                                                                                                                                                                        | `group_tags(group_id, tag_id)` join + a static taxonomy table.                                                                                                                    | We accept free text `tags` comma-separated (`CreateCircleDialog.tsx:29,85`). Needs a curated list + cap, not a text field.                                                                                                |
| Admin dashboard     | "To review" counters (Reported, Pending approvals, Moderation alerts, Potential spam) with _new today_ deltas; Tool shortcuts; Settings; Support.                                                                                                                                  | Queue counts materialised per group; each counter links to a filtered queue.                                                                                                      | We have no review queue. Reporting/moderation operations are gate-frozen (`postModerationOperations: false`). Build the surface; keep actions disabled with reasons.                                                      |
| Add features        | Card grid of installed features + "Other features" list with Add/Settings.                                                                                                                                                                                                         | Feature flags per group with per-feature settings docs.                                                                                                                           | No equivalent. Additive, but must be inert while gates are closed.                                                                                                                                                        |
| Group overflow menu | Manage your content, Manage notifications, Unfollow, Unpin, Share, Pause, Leave.                                                                                                                                                                                                   | Membership-scoped actions.                                                                                                                                                        | **Phase 8:** a collapsed "Circle menu" with Copy link, a device-local notification preference and Leave; Manage-your-content and Unfollow/pause are named unavailable because they need server state that does not exist. |

---

## 3. Current-state inventory (verified)

### 3.1 Auth / startup

- `auth/AuthContext.tsx:438` `SignInScreen` — one centred card, mode toggle
  `signin | signup`, email + password + display name, Google OAuth, guest mode,
  forgot-password. This is the entire pre-auth surface.
- `auth/AuthContext.tsx:335-346` — loading splash ("Warming up your brain…").
- `auth/AuthContext.tsx:400-427` — `PasswordRecoveryScreen`.
- `lib/supabase-auth.ts:403,414,438` — password sign-in, password sign-up,
  Google OAuth. No phone/OTP method exists anywhere in the codebase.
- `onboarding/OnboardingFlow.tsx:37` — post-auth 5-step machine
  `profile → interests → personality → experts → done`, server-revision-backed.
  **This already occupies the "tell us about yourself" moment.** Any signup wizard
  must not duplicate it; see §6.

### 3.2 Saved

- Save affordance: `feed/PostCard.tsx:659-667` (icon) and `:377,690` (menu items).
- State: `profile.bookmarkedPostIds` (`lib/types.ts:762`), written at
  `feed/PostCard.tsx:284-296` via `updateProfile({ ...profile, bookmarkedPostIds })`.
- Persistence path: `hooks/use-profile.ts:34` → `auth/AuthContext.tsx:298-322`
  → `PATCH /api/me/profile` with the raw patch object.
- API contract: `api-server/src/routes/me.ts:35-64` `ProfilePatchSchema` is
  `.strict()` and has **no** `bookmarkedPostIds`, `id`, `followerCount`, or
  `followingCount` key; `me.ts:66` `serializeProfile` does not return bookmarks.
- Collections: `hooks/use-boards.ts` (`Board`, per-owner, IndexedDB-only),
  `lib/db.ts:255-257` defines a **`bookmark_collections` store that nothing reads or
  writes**; `lib/types.ts:909-930` defines `BookmarkCollection` / `BookmarkItem`
  types with **zero references** outside their own declaration.
- No `/saved` route exists (`App.tsx:307-324`).
- Related known-bad state: `pages/HomeFeed.tsx:312` already tells the user
  "Saved posts are hidden until their visibility can be verified."

### 3.3 Edit profile

- `profile/EditProfileModal.tsx:24` — modal with three tabs (`basic`, `personal`,
  `family`), fields: picture URL, display name, bio (250), pinned details,
  open-to-work, hire-me, category, location, timezone (cosmetic, not persisted —
  `:177` uses `defaultValue="UTC"`), birthday, gender, languages, website links,
  spouse, parents, children, siblings, pet/sport/movie/instrument tags.
- `pages/ProfilePage.tsx:441-540` renders About: Personal Details, Links, Family,
  Interests & Tags. No Hobbies/Interests/Communities/Work/Education/Contact/Badges.
- Persisted shape: `UserProfile` (`lib/types.ts:731-766`) +
  `profiles.personal_details|family|tags jsonb`
  (`supabase/migrations/0001_initial_schema.sql:16-31`).
- API accepts only the fixed key sets in `me.ts:44-63` (`.strict()` per object).
- Discovery privacy exists only as a single `isDiscoverable` boolean
  (`pages/SettingsPage.tsx:28-52`, `profiles.is_discoverable`).

### 3.4 Circles / groups

- Type: `lib/types.ts:669-717` — `Community` with `name`, `description`, `image`,
  `coverImage`, `memberCount`, `privacy: public|restricted|private`,
  `visibility: open|gated|sealed`, `category`, `tags: string[]`, `language`,
  `location`, `charter{mission,scope}`, `role: steward|curator|contributor|observer`,
  `joinStatus`, `allowMature`, `createdBy`, `localOwnerId`.
- Admin UI: `community/CircleRootAdmin.tsx:16` — bottom sheet, six tabs, charter
  editor, member directory, promote/demote/observe, approve join, transfer
  stewardship. Local + shared paths interleaved.
- Creation: `community/CreateCircleDialog.tsx:22-42` — name, description, mission,
  scope, category, **free-text tags**, language, location, privacy, mature, icon and
  cover as data URLs.
- Listing/joins: `pages/CommunityPage.tsx` (843 lines) with Civilization /
  Purpose-Based / Leaderboard tabs; `hooks/use-communities.ts` (local IndexedDB
  mirror + shared API when `env.features.sharedCommunities`).
- API: `api-server/src/routes/communities.ts:115-467` — list, get, members, create,
  join, leave, approve, role patch, transfer stewardship, charter patch. All behind
  `requireSharedCircles`, which is false.
- No group settings doc, no rules list, no badges, no review queue, no feature
  toggles, no tag taxonomy, no pause/unpin/unfollow semantics.

---

## 4. Defects found while comparing (fix before adding anything)

These are observations from the code, not speculation. Each needs a confirming test
before it is declared fixed.

### 4.1 Duplicate visibility vocabularies — **RESOLVED (Phase 5)**

`Community.privacy` (`public|restricted|private`) and `Community.visibility`
(`open|gated|sealed`) describe the same axis; `lib/types.ts:709-715` says visibility is
_derived_ from privacy at read time. Two sources of truth for one decision. FB's model
is one privacy value plus a separate discoverability bit. **Resolved:** `privacy` is
canonical. `getRoomVisibility` (`lib/room-logic.ts`) projects from `privacy` first and
only falls back to a stored `visibility` when no `privacy` value exists at all, so a
stale stored label can no longer contradict the setting a steward chose.
`lib/room-logic.test.ts` pins the mapping, the contradiction cases and the
agreement case for every privacy value.

### 4.2 Bookmark writes are very likely failing for signed-in users — **RESOLVED (Phase 2)**

`PostCard` sends the whole profile object (`{...profile, bookmarkedPostIds}`) to a
`.strict()` Zod schema with no such key and several extra keys. That should produce a
400 and the catch-all "Bookmark not saved" toast — and the user's bookmark state is
then lost on reload because `serializeProfile` never returns it. Guest mode works
(IndexedDB). **Resolved:** saves now go through `hooks/use-saved-posts.ts` into the
`saved_posts` IndexedDB store (v22). `PostCard` no longer spreads the profile into
a PATCH, and `feed/postcard-saved-posts.test.ts` blocks the old shape from
returning. Saves are device-local and the UI says so; cross-device sync needs a
server column that does not exist yet.

### 4.3 Dead save scaffolding — **MARKED DEPRECATED (Phase 2)**

`bookmark_collections` store (`lib/db.ts:257`) and `BookmarkCollection`/`BookmarkItem`
types (`lib/types.ts:909-930`) are unused. Two competing collection models (`Board` vs
`BookmarkCollection`) plus a flat id list is three save systems. **Resolved by adoption:** `Board`/`Pin` is the only collection model and
`SavedPost` the only flat-save model. The unused `bookmark_collections` store and
`BookmarkCollection`/`BookmarkItem` types are now explicitly `@deprecated` in
source; they are not deleted because removing an IndexedDB store forces a
destructive upgrade.

### 4.4 Role/badge ambiguity we would inherit

FB itself renders Admin/Moderator toggles beside invented member badges, then shows a
"Standard roles" screen that omits the badges. Copying the layout without separating
authority from decoration would import the confusion. **Action:** our badge work must
be explicitly `authority: false` and must never appear in role enforcement.

### 4.5 Cosmetic fields that look persisted — **RESOLVED (Phases 3 + 5)**

`profile/EditProfileModal.tsx:177` timezone `<Select defaultValue="UTC">` is not tied
to state and never saved. Any accordion rebuild must either persist it or drop it —
silently accepting input and discarding it is the worst option. **Resolved:** the
timezone select and the two dead "Open to Work" / "Hire Me" switches were removed in
Phase 3. Phase 5 closed the second instance of the same defect: the Set Status dialog on
the profile page had a default-only Expiration select, a default-only Visibility select
and a Busy Mode switch with no storage behind any of them. All three are now disabled
with a written reason and the action is labelled **Preview Status**, pinned by
`pages/profile-status-preview.test.ts`.

---

## 5. Can we add fields without database migrations?

Yes, for most of it. `personal_details`, `family`, and `tags` are `jsonb`
(`0001_initial_schema.sql:24-26`) and the API's Zod objects are `.strict()`, so adding
`hobbies`, `interests`, `education`, `work`, `contactInfo`, and per-field audiences
requires **only** a TypeScript + API-schema change — no DDL, no new table, no flag
flip. That is the cheapest correct path.

What genuinely needs new storage (and therefore must wait for gate approval):

| Need                     | Would require                        | Verdict                               |
| ------------------------ | ------------------------------------ | ------------------------------------- |
| Cross-device saved posts | new table or column + API + RLS      | Defer; keep local with honest copy    |
| Phone verification       | Supabase phone provider + SMS vendor | Defer until owner decides (§7 Q2)     |
| Circle rules ordering    | new table/column                     | Defer; local array in a settings doc  |
| Badge assignments        | new table                            | Defer; local-only, `authority: false` |
| Review queue counts      | new tables + moderation ops          | Surface only, actions disabled        |

---

## 6. Non-duplication rules (binding for this work)

1. **One auth screen.** Edit `SignInScreen` in `auth/AuthContext.tsx`; do not create a
   second sign-in route or a parallel auth context.
2. **One post-auth onboarding.** `OnboardingFlow` owns `profile → interests →
personality → experts`. The signup wizard must collect only what onboarding does
   not (real name, DOB, consent, optional phone) and must hand off at `done`. No
   duplicated interest picker.
3. **One save model.** `Board`/`Pin` is the collection model; `bookmarkedPostIds` may
   remain as a fast flag but must have exactly one writer and one reader module.
4. **One profile editor.** Extend `profile/EditProfileModal.tsx`. No second edit
   surface, no separate "hobbies page".
5. **One role vocabulary.** `steward | curator | contributor | observer`. Badges are
   decoration with `authority: false`.
6. **One circle admin.** Extend `community/CircleRootAdmin.tsx` under the FB IA; do not
   add a second admin sheet for settings.
7. **Gates stay closed.** No change to `content-release-gates.ts`, no new env flag that
   weakens a gate, no migration applied to primary.
8. **No Facebook branding.** FB's layout grammar (single decision per screen, one
   primary action, row+chevron lists, accordion sections) is fine to adopt. Meta
   logos, the "f" mark, the wordmark, and Facebook's exact blue on a sign-in screen
   are not — an app that looks like Facebook's login is indistinguishable from
   phishing. Use MindSpool's palette and name throughout.

---

## 7. Decisions recorded (2026-12-17)

| Decision        | Choice                                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fidelity        | FB information architecture and interaction grammar, MindSpool skin and palette. No Meta logo/wordmark/brand colour.                                                                                     |
| Auth depth      | Multi-step wizard (name → birthday → gender → credentials → consent), handing off to the existing `OnboardingFlow`. No SMS: there is no phone provider, so the number is optional and stored unverified. |
| Field storage   | Extend the existing `personal_details` jsonb plus `ProfilePatchSchema`. No DDL, no migration, no schema drift.                                                                                           |
| Circles         | Reorganise the UI on existing capabilities **and** prepare the gated backend routes/migrations, left unapplied and flag-off.                                                                             |
| First increment | Auth/startup.                                                                                                                                                                                            |

---

## 8. Phased plan (after decisions)

**Phase 0 — Safety rails (½ day).** Confirm the §4 defects with tests; add a
source-level guard test asserting a single writer per store (the repo already uses this
pattern, e.g. `scripts/feature-smoke-test.ts`). No UI change.

**Phase 1 — Auth/startup.** Rebuild `SignInScreen` as the FB-style entry (logo block,
language row, mobile-or-email + password, primary button, forgot, create-account,
footer). Add a wizard route behind it: name → birthday (with the age guard FB shows as
"0 years old") → gender → contact (email required, phone optional) → terms → handoff to
`OnboardingFlow`. Progress stays in local draft state until submit; nothing is written
to Supabase until the final step. Files: `auth/AuthContext.tsx`, new
`auth/SignupWizard.tsx`, `lib/types.ts` (optional `realName`, `dateOfBirth`,
`genderVisibility`), `api-server/src/routes/me.ts` schema, tests.

**Phase 2 — Saved (implemented).** New `/saved` route: tabs Saved items / Collections, type filter,
time buckets, row layout per screenshot, overflow menu (remove, add to collection).
Consolidate `Board`/`Pin` as the only collection store, add a single `useSavedPosts`
hook, fix §4.2, delete or adopt §4.3. Files: `App.tsx`, `pages/SavedPage.tsx`,
`hooks/use-saved-posts.ts`, `feed/PostCard.tsx`, `lib/db.ts` (migration of the dead
store), tests.

**Phase 3 — Edit profile (implemented).** `EditProfileModal` is now one accordion
(Intro, Category, Personal details, Contact info, Work, Education, Hobbies, Interests,
Travel, Communities, Badges) with per-field audience selects, repeatable work/education
rows and a single awaited Save. Two fields that were cosmetic (timezone select,
"Open to Work"/"Hire Me" switches) were removed rather than faked. Writes go through
`lib/profile-patch.ts`, which sanitises any patch to exactly the keys `ProfilePatchSchema`
accepts; the schema gained `work`, `education`, `hobbies`, `places`, `interests`,
`personalDetails.visibility` and `family.relationship` — jsonb only, no DDL. Audience
vocabulary is `public | only me` because there is no friends graph; that constraint is
enforced on our surfaces and is _not_ a server-side visibility engine. Files:
`profile/EditProfileModal.tsx`, `lib/profile-patch.ts`, `pages/ProfilePage.tsx`,
`lib/types.ts`, `auth/AuthContext.tsx`, `api-server/src/routes/me.ts`, tests.

**Phase 4 — Circles (implemented).** `CircleRootAdmin` now follows the group IA:
**Circle info** (privacy explained in words, description, charter, tags, member row,
copy-link, and named-unavailable rows for activity log / cover photo / Circle status),
**Circle settings** (basic info, charter, membership, manage discussion), **Roles**,
**Review queue**, **Tags**, **Badges** and **Add features**. Tab availability is derived
once in `lib/circle-admin.ts` from the viewer's role and the shared-Circles gate, so a
member never sees a settings panel they cannot use and a curator sees a written reason
instead of dead controls. Circle settings writes (`updateCircleDetails` / `updateCircleTags` /
`updateCirclePrivacy`) work on local Circles through IndexedDB and on shared Circles
through the gated `PATCH /api/communities/:id/settings` endpoint added in Phase 6. Badges are
labelled `authority: false`: stewards cannot mint, grant or revoke them. Files:
`community/CircleRootAdmin.tsx`, `lib/circle-admin.ts`,
`hooks/use-communities.ts`, `supabase/proposals/circle_admin_v1.sql`, tests.

**Phase 5 — Verification (implemented).** Ran `npm run typecheck`, `npm run lint`,
`npm test` and `npm run build`; served the app through the preview host and checked
every route in scope (`/`, `/login`, `/saved`, `/profile`, `/community`) returns 200
while a non-allowlisted `Host` still gets 403. Browser automation is unavailable in this
environment, so component behaviour is covered by server-render and happy-dom
interaction tests instead of a scripted device pass.

Leftovers closed during verification:

- §4.1 (one privacy vocabulary) and §4.5 (cosmetic fields) — see those sections.
- **Tag picker parity.** `CreateCircleDialog` still accepted free-text tags with no cap
  while the admin sheet enforced a curated taxonomy of two. A Circle could therefore be
  created with tags its own editor would silently drop. Creation now uses the same
  `CURATED_CIRCLE_TAGS` / `toggleCircleTag` / `normaliseCircleTags` helpers, pinned by
  `community/create-circle-tags.interaction.test.tsx`.
- **Dead code.** `isVisibleToViewers` was exported but unused: this app only renders the
  owner's own profile, so there is no viewer to enforce against. Removed rather than
  left as a function that implies a server-side visibility guarantee.
- **Audience labelling.** About now shows an **Only me** chip on location, birthday,
  gender and relationship, matching the phone row, so the audience metadata the accordion
  writes is visible where it is read.

**Phase 6 — Circle settings write path (implemented).** One endpoint,
`PATCH /api/communities/:id/settings`, behind `requireSharedCircles` +
`requireAuth` + `requireMappedIdentity`. Body is `.strict()` and accepts only `name`,
`description`, `tags` (curated taxonomy from `lib/circle-admin.ts`, max 2) and
`privacy` (`public | restricted` — invite-only is refused because there is no verified
invitation workflow). Absent fields are sent as `null` and the RPC leaves them
untouched. The RPC (`update_community_admin_v1`) re-checks the actor against the row's
steward and is defined only in `supabase/proposals/circle_admin_v1.sql`, which remains
unapplied — the endpoint returns `FEATURE_DISABLED` long before reaching it in this
build. Client side, `updateSharedCommunitySettings` verifies the server echoed the
change it was asked for instead of trusting a 200.

**Phase 7 — group-style Circle page + labelled members (implemented).** The Circle
sheet opens with the reference group header (cover strip, avatar, name, privacy ·
member count · your membership state) rendered in MindSpool's own palette, and the
avatar stack is built from the Circle's real `memberNames`/`memberCount` — the `+N`
remainder is arithmetic on stored counts, not a decorative number. Role language is
centralised in `lib/circle-admin.ts` (`ROLE_PRESENTATION`: Steward, Curator,
Contributor, Observer, each with a plain capability line), so a member is labelled
identically everywhere. The admin sheet's tabs became `info · dashboard · members ·
settings · tags · badges · features`: **Admin tools** carries only the counters the
app can actually compute from the member directory (pending join requests, members,
and the steward/curator split) and lists reported content, moderation alerts,
potential spam and scheduled posts as unavailable with a reason instead of printing
zeros; **Members** groups active members by role, keeps
pending requests in their own section, and lets a steward change a role or transfer
stewardship from the row itself. Pending members never appear in the member list,
and the Members tab states the closed shared-Circles gate rather than showing an
empty directory.

**Phase 8 — group card, Circle menu, honest notification preference (implemented).**
Three remaining pieces of the reference group surface, all built on data the app
already has:

- **Circle cards** now follow the group card order — cover strip, overlapping Circle
  avatar, name, then `privacy · member count · your membership state` — before the
  mission and tags. The cover falls back to a MindSpool gradient when the Circle has
  none, so no card is blank or borrowed imagery.
- **Circle menu** (`community/CircleOverflowMenu.tsx`): a collapsed row that expands into
  Copy link, the notification levels, and Leave Circle for members. Copy link produces
  `/community?circle=<id>`, and `CommunityPage` now honours that parameter, so the copied
  address genuinely reopens the Circle instead of landing on the list.
- **Notification preference** (`lib/circle-notifications.ts`) is stored per Circle on this
  device only — `All activity / Highlights / Muted` — and the panel says so
  (`CIRCLE_NOTIFICATION_NOTICE`). There is no push or email transport in this build, so
  the UI never implies a subscription exists; a refused write (blocked or full storage)
  is reported to the user instead of being shown as saved.
- **Manage your content** and **Unfollow or pause** are listed with the reason they
  cannot run: post-level management needs the gate-frozen moderation operations, and no
  Circle activity feed exists on this device to unfollow or pause.
- **Markup fix:** the "Your Circles" pills were a `role="button"` span nested inside a
  button — invalid interactive nesting that also fired the leave action from the same
  element that opened the Circle. They are now a plain name button plus a separate
  `aria-label="Leave <name>"` button, and leaving routes through the same handler as
  the menu.

**Phase 9 — the Circle page (implemented).** The Circle used to be a modal inside the
list. It is now a page at `/circles/:id` with the reference group layout, so a Circle
has an address, a back link and a place for its own tabs:

- **Header:** cover banner, overlapping 24×24 avatar, name, and one line of
  `privacy · members · you are <role>` — all from the stored record.
- **Tab strip** (`CIRCLE_PAGE_TABS`): **Discussion**, **People**, **About**, **Files**.
  Files exists only to state its gap; the other three are filled with real data.
- **Discussion:** the check-in composer (members who are not Observers), the Circle's
  check-in history rendered with the same `PostCard` as the feed, the paused-Library
  notice and the relay-unavailable card. Each check-in states that it is stored on this
  device only.
- **People:** `CircleMemberList` for shared Circles — grouped by role, role actions for
  the steward only. For a device-only Circle it lists the stored `memberNames` and says
  plainly that roles are not recorded, instead of inventing one per person
  (`CIRCLE_LOCAL_PEOPLE_NOTICE`).
- **About:** charter mission/scope, description, the privacy explanation in words, tags,
  and a definition list built by `circleAboutRows` (privacy, members, and only the
  optional fields that are actually stored), followed by the four named gaps.
- **Right rail:** About summary, a member preview with an honest `+N more` (arithmetic on
  `memberCount`), and the Circle menu.
- The list now navigates here (`openCircle`), the old `?circle=<id>` address forwards to
  it, and the admin sheet's "copy link" writes the same address, so every path agrees.
- Shared pieces moved out of the two pages rather than being duplicated:
  `community/MembershipButton.tsx` and `hooks/use-circle-data.ts` (check-ins + Library).

**Phase 10 — deep debugging and production hardening (implemented).** Every surface
added in Phases 1–9 was re-read against its own claims, the full suite was run, and the
project's own smoke suite was repaired so it tests the code that exists.

Defects found and fixed:

1. **Per-Circle state leaked between Circles.** `/circles/a` → `/circles/b` kept the same
   component instance, so a tab, draft, member list or error from `a` could be shown
   against `b` — including another Circle's member rows. The route now keys the view on
   the id, and a regression test moves between two Circles in one root.
2. **The Circle tab strip was not a tablist.** Four `role="tab"` buttons inside a bare
   `<nav>`, no `tabpanel`, no keyboard movement. It is now a proper `tablist` with
   `aria-controls`, a roving `tabindex`, `tabpanel` labelling and Arrow/Home/End keys.
3. **Check-ins could be written twice** by a double tap before the first mutation
   resolved. The button now guards and reports `aria-busy`.
4. **The Circle menu kept the previous Circle's notification level** when a parent reused
   the instance. It re-reads the stored level when the `circleId` prop changes.
5. **The Circles destination opened on the wrong panel.** `/community` defaulted to the
   "connections" tab, which renders "People discovery is not connected" — so every visitor
   landing on Circles saw an unavailable screen instead of their Circles. The default is
   now the Circles tab, pinned by the first behavioural test of that page.
6. **A new Circle said "1 member" while its People tab said no names were recorded.** The
   creator's display name is now part of the record at creation (`lib/circle-membership.ts`),
   with the count kept honest when a display name is missing.
7. **Profile carried fabricated content.** The Mentions tab rendered two invented mentions
   with invented timestamps, and Favourites rendered an invented brain with a fabricated
   star count, node count, "1 Favorite" counter and an Unstar button that only raised a
   toast. Both panels now state what is missing, Favourites points at the one real save
   model (Saved), and the Activity tab's decorative search box and type filter — which
   filtered nothing — were removed. Guarded by `pages/profile-activity-privacy.test.ts`.
8. **The smoke suite was testing code that had moved or never existed.** Five of its
   thirty-eight checks were red against both dev and production for the wrong reasons;
   each was re-pointed at the code that owns the behaviour (branch fork → `lib/db.ts`,
   PostCard → the Circle page, renamed dev seed ids, `/ready`'s honest 503 contract, a
   scoped `frame-ancestors` instead of the retired preview host) and `BASE_URL` support was
   added so the same script runs against a production build. Result: **38/38 in dev and
   38/38 against `node dist/server.cjs`**, with environment-dependent checks reported as
   explicit skips instead of silent passes.
9. **Dead weight removed:** `lib/confetti.ts` (no references anywhere) and the duplicate
   `scripts/feature-smoke-test.outer.ts`.

---

## 9. Risks

| Risk                                   | Mitigation                                                        |
| -------------------------------------- | ----------------------------------------------------------------- |
| Accidentally enabling gated surfaces   | No gate edits; UI degrades with explicit reasons                  |
| Primary schema drift                   | No DDL; jsonb-only extension                                      |
| Duplicate stores/roles                 | §6 rules + source-guard tests                                     |
| Phishing resemblance                   | No Meta branding; our palette; visible product name               |
| Regressing the working signing-in path | Keep Supabase calls identical; wizard is additive and cancellable |
| Silent data loss (bookmarks, timezone) | §4 fixes with tests before UI                                     |
| Large refactor breaking tests          | One surface per phase, tests green between phases                 |

---

## 9b. Fabrication cleanup (2026-12-17, after Phase 10)

A second pass looked for data the product _claimed_ but could not source. Four surfaces
presented invented people or invented metrics as live product data:

| Surface               | What it showed                                                                                                                | Now                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Desktop Discover rail | "Suggested Networks" (three brains by fake authors) and "Active Contributors" (three invented people with fake online status) | `layout/DiscoverRail.tsx` lists the account's own newest Brains from `hooks/use-device-brains.ts`, or says none exist on this device |
| Answer composer       | A hard-coded bank of five questions attributed to invented experts, with invented Circles and answer counts                   | Only real question posts from the feed; empty state says so                                                                          |
| Profile leaderboard   | An IndexedDB seed of invented users, ranks, scores, badges and a fabricated personal XP total                                 | Deleted with its only consumer; Profile and Community already state leaderboards are paused                                          |
| New-account feed      | Twelve "cold start" posts with invented authors, upvotes and comment counts                                                   | Deleted; auto-seeding was already removed, so only the first-run banner helpers remain                                               |

Dead modules removed with them: `hooks/use-topics.ts`, `hooks/use-recommendations.ts`,
`profile/ContributionHeatmap.tsx`, `profile/ProfileJourneyChart.tsx`, `lib/api/topics.ts`, and the
then-unused `recharts` dependency. `pages/fabricated-content-guards.test.ts` fails if any invented
person name returns, and `layout/discover-rail.render.test.tsx` pins the real-data behaviour.

---

## 10. Remaining gaps (known, not hidden)

> Every row below is gated by either a frozen feature gate or a schema change that has not been
> applied. `docs/BLOCKED_WORK_PROPOSALS.md` records, for each one, the exact change required and the
> acceptance test that would prove it; `docs/REMAINING_WORK_PLAN.md` records what was finished
> instead.

| Gap                                                 | Why it is still open                                                                                                   | Where the UI says so                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Cross-device saved posts                            | Table + route are written and replayed (proposal 0031, `saved-posts.ts`); the table is not applied and the flag is off | Saved page states saves are device-local                                                          |
| Per-field audience enforcement                      | No friends graph and no other-user profile view exists; audiences are display metadata for the owner                   | Accordion labels the value; About shows "Only me"                                                 |
| Shared Circles (join, roles, charter, review queue) | `sharedCircles` gate is hard-frozen                                                                                    | Every shared panel states the gate is closed                                                      |
| Circle settings on a shared Circle                  | Endpoint and client are implemented and tested, but the shared Circles gate is hard-frozen                             | UI writes locally and says so; the gated path is exercised by `communities.settings.http.test.ts` |
| Phone verification                                  | No SMS provider integrated                                                                                             | Number is stored unverified and never labelled confirmed                                          |
| Circle rules, badges assignment, feature toggles    | Need new tables and review workflows                                                                                   | Settings/Badges/Add features panels list them as unavailable                                      |
| Circle notification delivery                        | There is no push or email transport; only a device-local preference exists                                             | Circle menu states "Saved on this device only … nothing is sent"                                  |
| Post-level self-service ("Manage your content")     | Route + SQL written (proposal 0029, `post-removal.ts`); the frozen `postModerationOperations` gate keeps it off        | Circle menu names the reason and shows no dead control                                            |
