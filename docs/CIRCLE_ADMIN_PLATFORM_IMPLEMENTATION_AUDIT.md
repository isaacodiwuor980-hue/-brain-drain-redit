# Circle Administration & Community Platform — Implementation Audit

**Status:** In progress  
**Target:** `feature/circle-admin-platform`  
**Baseline:** `arena/10f21561-brain-drain-redit`  
**Scope:** Integrate the supplied two-part administration specification into the existing MindSpool Circle system. This is not a separate application.

## Non-negotiable architecture decisions

1. Existing Circle membership roles remain unchanged: `steward`, `curator`, `contributor`, and `observer`.
2. New administration roles are a separate authority layer: `owner`, `co_owner`, `admin`, and `moderator`.
3. The initial Circle steward is the candidate bootstrap Owner, but subsequent administration-role changes must not mutate Circle membership roles or stewardship.
4. All privileged decisions must be enforced by Supabase-backed server operations. Client role checks are presentation only.
5. New shared administration endpoints and data remain disabled behind source-owned and database feature gates until migrations, authorization tests, recovery checks, and two-account acceptance pass.
6. No migration is to be applied to a live Supabase project as part of this implementation branch. Existing primary/staging schema reconciliation and recovery blockers remain authoritative.
7. Preserve existing Circle features, feed/TSRG, messaging, Stories, events and privacy boundaries. Do not enable any unrelated release gate.

## Repository evidence and current baseline

| Area | Verified existing implementation | Gap against the specification |
|---|---|---|
| Circle identity and membership | `communities`, `community_members`, public/restricted visibility, active/pending membership, join/leave and member listing | Invited, suspended, muted and banned member states are not represented by the current membership status contract |
| Existing Circle roles | Steward, Curator, Contributor, Observer; server RPCs protect approvals, role changes and stewardship transfer | These roles do not implement the requested four-tier administration hierarchy |
| Circle admin UI | `community/CircleRootAdmin.tsx` contains info, admin tools, members, settings, tags, badges and feature tabs | Several panels explicitly show unavailable placeholders; there is no complete moderation or governance workspace |
| Circle settings | Existing server settings route covers name, description, tags and public/restricted privacy; charter has a separate route | Cooldown, cover safe-area editing, posting permissions, anonymous posts, reshare controls and persistent dynamic tabs are not fully implemented |
| Moderation | `api-server/src/routes/moderation.ts` is a global-admin post-decision route using verified allow-listed admin email and recent authentication | It is not a Circle-scoped moderator system; no complete Circle report queue, moderator role checks, rule citations or graduated enforcement workflow is established |
| Audit | Existing post moderation decision migration records post decisions | There is no verified unified chronological audit log for all Circle admin, moderator and automated actions |
| Messaging | Existing conversation/message API and shared-messaging gate exist | Topic-based Circle group chat parity and integration with existing voice notes/Q&A/sub-circles require separate verification |
| Search | Existing search API exists | In-Circle scoped author/date/media filters and lightweight hashtags require verification and implementation |
| Events | Existing events route exists | Circle-specific event registration, ticketing and paid tiers require verification; do not assume existing global events satisfy these requirements |
| Files and guides | Circle page currently has a file/library surface with unavailable states in some flows | Guides/Units, featured pins and a persistent file repository need server-backed storage and access controls |
| Badges | Existing badge surface states that badges are earned, not admin-granted | Add noncompetitive Rising Contributor, Visual Storyteller and Group Expert only through verified award criteria; do not add a public leaderboard |

## New administration role contract

| New role | Authority |
|---|---|
| Owner | Highest authority; cannot be removed or demoted by any lower role; controls core governance and all administrative assignments |
| Co-Owner | Manages Admin and Moderator assignments; cannot remove or replace Owner or manage another Co-Owner |
| Admin | Uses only the explicit capabilities granted by Owner/Co-Owner; Admin appointment requires qualifying engagement-badge evidence |
| Moderator | Handles permitted moderation queues, alerts, scheduled posts and day-to-day enforcement; no implicit authority to change governance or appoint administrators |

Fine-grained capabilities are:
- `membership_approval`
- `role_assignment`
- `content_moderation`

The initial pure TypeScript policy model is in `lib/circle-admin-governance.ts`. It is not a substitute for database/API authorization. The server and database must independently validate the actor, target role, active Circle membership, badge eligibility, permission set and audit write in one transactional operation.

## Implementation sequence

### Phase A — Governance foundation
- [x] Create the separate role vocabulary and pure permission-resolution model.
- [x] Add unit tests for Owner protection, Co-Owner boundaries, Admin badge qualification and capability toggles.
- [ ] Add server-owned administration membership, invite and immutable audit schema as a proposal first.
- [ ] Implement atomic RPCs for bootstrap, role assignment/revocation, permission updates and audit recording.
- [ ] Add Circle-scoped API routes and two-account authorization tests.
- [ ] Add the role/permission management UI to the existing Circle admin workspace.

### Phase B — Member lifecycle and moderation
- [ ] Expand member lifecycle without breaking existing `active`/`pending` records.
- [ ] Implement screening questions, rule agreement, bot vetting integration, invite tracking and member-state transitions.
- [ ] Implement post/comment reports, full thread context, review queues, bulk actions, feedback and graduated enforcement.
- [ ] Implement explainable Admin Assist criteria with versioned rules, reason codes, false-positive tracking and a human-review path. Automated actions must never silently bypass appeal or audit requirements.
- [ ] Implement moderation alerts and scheduled publishing with durable server jobs.

### Phase C — Insights and settings
- [ ] Add aggregate health, queue, growth and contribution metrics with defined windows and query semantics.
- [ ] Add the unified, searchable, append-only audit trail.
- [ ] Add name cooldown, cover safe-area handling, posting/anonymous/reshare permissions and dynamic tabs with persisted per-Circle state.

### Phase D — Community parity
- [ ] Guides/Units, featured pins and permission-checked Files repository.
- [ ] Circle-scoped search, author/date/media filters and lightweight hashtags.
- [ ] Topic-based group chats while preserving existing voice notes, Q&A threads and 50-member sub-circles.
- [ ] Welcome automation, scored membership questionnaires and rule-citation popovers.
- [ ] Noncompetitive badge criteria and award history; no public leaderboard.
- [ ] Native Buy/Sell posts, paid subscriber tiers and ticketed event registration, without breaking existing Events.

## Safety and release criteria

- Every privileged route validates the Supabase-authenticated actor server-side; never trust a client-supplied role, badge, actor ID or permission.
- Role assignment and permission changes must be atomic and append an audit event in the same transaction.
- Owner protection must be enforced in SQL/RPC, not just UI.
- A lower role cannot grant itself or another user greater authority.
- Badge eligibility for Admin appointment must be derived from trusted server-side badge records and checked at assignment time.
- Moderation actions must be idempotent, reason-coded, attributable and reversible where the action semantics allow it.
- Member privacy and anonymous-author visibility must be enforced server-side. Moderator-only author identity must never leak to ordinary members or search results.
- Feature flags default off. No source-owned gate is changed to true by this work.
- No live migration, feature enablement, production deployment or Netlify change is authorized by this branch.
- CI, focused tests, migration contract tests, concurrency tests and two-account signed-JWT acceptance are required before requesting merge.

## Immediate next work

Complete the server/database governance boundary first. Do not build a visually complete admin screen that implies permissions the API cannot enforce. Once the server contract is in place, wire the existing Circle admin tabs to real data and replace unavailable placeholders incrementally.
