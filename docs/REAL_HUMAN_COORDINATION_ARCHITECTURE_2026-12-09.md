> **Historical design snapshot (December 2026).** Current implementation and release status are recorded in `PROGRESS.md` and `docs/PRIMARY_STAGING_RELEASE_GAP_2026-12-13.md`. Live TSRG, shared feed and Brain collaboration remain release-gated. This document is not deployment approval or authorization to apply a proposal migration.

# Real Human Coordination — Expert and Brain Collaboration

**Product decision (9 December 2026): Real Human Coordination is a required product capability. It must not be deleted or treated as an abandoned tab.** Stories are an existing product feature to preserve; this work must not redesign or remove Stories.

This document corrects the scope of prior cleanup notes and defines how Real Human Coordination should extend the existing Brain/branch workflow. It is a design and implementation contract, not a claim that multi-user cloud collaboration is already live.

## 1. Product purpose

Real Human Coordination connects a person with an expert, mentor, collaborator or trusted peer who can help them make progress on real work stored in their Brain library.

With the owner's explicit permission, a connected expert can:

- inspect the selected Brains and their reasoning structures;
- identify missing context, unresolved nodes, weak assumptions, gaps in evidence or implementation risks;
- ask focused questions and leave contextual comments;
- suggest improvements, alternative paths, sources, examples and next steps;
- work on an isolated branch, propose edits and submit a Git-style change request;
- help the owner compare alternatives, resolve a problem and decide what to merge;
- inspire new directions, projects or learning pathways without silently changing the owner's work.

The purpose is not merely a mentorship appointment or a messaging screen. It is an ongoing, permissioned collaboration workspace over selected knowledge artifacts.

## 2. Preserve and extend existing systems

Do not create a second Brain engine, version system, branch system, merge system, social graph or notification system.

Existing implementation findings at the current PR head:

- `api-server/src/routes/experts.ts` provides expert applications, a public verified-expert directory, owner application status and an administrative credential-review flow.
- `api-server/src/routes/mentors.ts` provides a mentorship request lifecycle with versioned transitions and default-off release gates. A mentorship record alone does not grant access to any Brain.
- `lib/api/community.ts` exposes the corresponding expert and mentor client APIs.
- `lib/types.ts` already defines `BrainVersion`, `Branch` and `PullRequest` types.
- `PostCreator.tsx` can attach a locally owned Brain to a question/post through its `brainId` field. `lib/types.ts` defines `BrainContribution`, and IndexedDB has a `brain_contributions` store. Inspection found the type/store scaffolding but no complete contributor submission, owner review or merge flow wired to it.
- `hooks/use-brain-repo.ts` stores branches and pull-request records in IndexedDB. Versions are now intentionally empty until commits can be durably persisted; no fabricated version is shown as recoverable. Forking copies the selected local default branch's nodes and remaps graph edges.
- `BranchManagerSidebar.tsx` and `BrainDrawer.tsx` now state clearly that this workspace is local-only; fabricated commit/author/protection labels and toast-only review/merge actions were removed or gated. Local branch create, delete, rename and default selection are backed by atomic IndexedDB operations. These operations do not create a shared expert session.
- `api-server/src/routes/experts.ts` provides a verified-expert directory and credential workflow; `api-server/src/routes/mentors.ts` provides mentorship lifecycle. Neither grants Brain access.
- `api-server/src/routes/brains.ts` keeps the legacy `POST /api/brains` disabled with HTTP 503. A separate owner-only `GET /sync-state` and `PUT /snapshot` CAS path now exists, with typed clients, route guards, allowlisted snapshot validation, operation receipts and synthetic regression tests. The owner UI explicitly invokes that path before initializing or syncing the collaboration repository. This is implemented repository code, not a connected/live cloud-save capability: both the application configuration gate and database `brain_snapshot_cas_v1` flag default off, and the connected primary schema remains unverified.
- The owner-side Brain Drawer has a `Work with Experts` panel. It lists verified expert profiles and supports per-Brain `view`, `comment`, `contribute` and `review` grants plus revocation. Before any grant, it verifies the active Supabase session and owner identity, loads the owner’s Brain, rejects private inline attachments or a stale cloud revision, saves the full allowlisted snapshot through the owner-only CAS endpoint, initializes the repository if needed, synchronizes the current canonical snapshot into main commit history, and only then writes the requested grant. A failed stage prevents the grant.
- The replacement cloud-save contract is in proposal `supabase/proposals/0028_brain_snapshot_cas_v1.sql`; typed clients and authenticated routes expose revision read and snapshot save. The old `POST /api/brains` writer remains revoked/disabled. The proposal adds owner-scoped revision state, operation receipts, server-side allowlist validation, node/link checks and default-off `brain_snapshot_cas_v1` database gating. Application code also requires `SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED`; both gates default off.
- Owner edits after repository initialization now have an explicit main-sync operation. It appends an immutable owner commit when the canonical snapshot changed, preserves the previous commit, and marks open or changes-requested proposals conflicted rather than silently rebasing contributor work. Sync retries replay the original operation receipt.
- `api-server/src/routes/brain-collaboration.ts` now defines authenticated, default-off routes for shared Brain listing/detail, owner grant list/create/revoke, repository initialization, branch list/create/read, commits, change requests, review comments/decisions and owner-only merge. The server derives the actor from the authenticated Supabase identity; the client supplies an expert profile ID, which the database resolves to its account.
- `lib/api/community.ts` exposes typed methods for the access-grant and Git collaboration routes. Service RPC arguments use the actor UUID derived from the verified Supabase token, never a caller-supplied owner or actor ID.
- `supabase/proposals/brain_collaboration_access_v1.sql` proposes owner-controlled per-Brain grants, expiry/revocation, operation receipts and a shared read projection that excludes attachment payloads. It has not been applied.
- `supabase/proposals/brain_collaboration_git_v1.sql` proposes repository initialization, immutable allowlisted snapshots, isolated contributor branches, commits, change requests, contextual review comments, grant-scoped branch visibility and owner-only compare-and-swap merge. It has not been applied or verified against the primary schema.
- `PublicBrainLibrary.tsx` has a separate `Shared with me` section that reads only through the grant-checked API. For `contribute` grants, it can create or resume an isolated server branch, edit allowlisted Brain text/node fields, save expected-head commits and submit a proposal for owner review. For `comment`, `contribute` and `review` grants, collaborators can inspect submitted proposals, view the proposed Brain content and leave contextual comments attached to a node or the proposal. Snapshots exclude private attachments. The page does not write the owner's main branch or expose merge controls.
- `BrainDrawer.tsx` can list proposals, display added/changed/removed node diffs, record contextual review comments, request changes, reject and invoke owner-only merge. No browser-side action is treated as a merge unless the API confirms it.
- `hooks/use-brain-repo.ts` and `lib/db.ts` still provide local-only branch storage for offline/local work. Those branches are distinct from the new server-backed shared branches; the local Brain editor still needs complete branch-aware loading/saving.
- Synthetic PostgreSQL tests exercise grant creation/revocation, isolated commits, change requests, diffs, merges, conflict paths, and revocation checks. HTTP tests cover the collaboration routes. CI on the exact current head must pass, and these tests do not substitute for connected Supabase/PostgREST two-account tests.

These distinctions matter: a verified expert profile or mentorship is not blanket Brain access. The direct expert workflow now has a repository implementation path, but it remains gated and is not live until reviewed SQL, primary-schema reconciliation, backup/restore and connected authorization tests pass. The Ask Community `PostCreator` Brain attachment is still a local attachment field, not a permission grant or a finished public contribution flow; it must converge on these same APIs before contributors can inspect a private attached Brain.

## 3. Permission model

A connection is not blanket permission to inspect a person's entire account.

The owner must deliberately choose the library scope and grant. Support these levels:

| Permission | Expert can do | Expert cannot do |
|---|---|---|
| View | Read the selected Brain and permitted attachments | Edit or export other library content |
| Comment | View and leave contextual feedback | Change Brain content |
| Contribute | Create a private branch, commit changes and open a change request | Write to the owner's main branch |
| Review | Inspect diffs, discuss and suggest changes | Merge unless separately granted by the owner |
| Manage (owner only by default) | Change collaborators and access grants | Transfer ownership implicitly |

Grant scope is an explicit list of selected Brains or a deliberately shared collection. Do not default to whole-library access. If a collection is selected, show its contents and the permission level before confirmation. A user may grant different permissions to different experts.

A mentorship connection may make an expert discoverable and provide collaboration context, but it must never silently create a Brain permission. The owner confirms the exact scope. Revocation is immediate for subsequent server reads and writes. Previously downloaded information cannot be remotely recalled; communicate that limitation honestly.

Private attachments, uploaded documents, external references and any sensitive fields require their own access checks. A Brain grant must not become a path to unrelated private library records.

## 4. Collaboration entry paths

Real Human Coordination must support two related entry paths using the same Brain repository, permission and review services.

### Direct expert collaboration

1. The owner opens a Brain from the Library.
2. The owner selects an expert or collaborator, or accepts a request.
3. The owner grants access to only the chosen Brain(s) and chooses View, Comment, Contribute or Review.
4. The expert reviews the Brain, asks questions, gives inspiration and, with Contribute permission, proposes isolated-branch changes.
5. The owner reviews the change request and controls any merge.

### Ask Community / attached Brain collaboration

1. A user asks a question and attaches a Brain that may be incomplete, unresolved or in need of improvement.
2. The post must make the attachment's sharing scope explicit. A private Brain is never made public merely because a post references its ID.
3. Eligible contributors can inspect only the shared Brain projection allowed by the post and its owner's access policy.
4. A contributor creates a separate branch and proposes an answer or improvement. Multiple contributors may explore competing solutions without overwriting one another.
5. The question/Brain owner compares the proposals, reviews reasoning and evidence, asks for clarification, merges selected changes or rejects them.
6. Accepted contributions are attributed and recorded. A merge updates the canonical Brain only through the same immutable, atomic repository commit path as direct expert collaboration.

The existing `BrainContribution` type and `brain_contributions` IndexedDB store are scaffolding for this second path, not proof that the workflow is implemented. The existing `PostCreator` `brainId` attachment is also not an access grant. Both flows must converge on the same server-side grants, branches, commits, diffs and merge rules; do not create two separate merge engines.

## 5. Git-style collaboration workflow

1. The owner selects one or more Brains from the library.
2. The owner connects with an expert or accepts a collaboration request.
3. The owner reviews the access scope and chooses View, Comment or Contribute.
4. The expert sees only the approved workspace and its current revision.
5. The expert can inspect the structure, highlight gaps, ask questions, provide inspiration and propose an improvement plan.
6. To edit, the expert creates or continues an isolated branch based on a specific main revision.
7. The expert makes changes on that branch, with a message explaining the rationale and evidence/source references.
8. The expert opens a change request against the owner's main branch.
9. The owner sees the contributor, branch, base revision, changed nodes, before/after values, evidence, comments and timestamp.
10. The owner may merge, merge selected non-conflicting changes, request changes or reject/close the request.
11. When changes are requested, the original contributor updates the same isolated branch, commits a new revision and resubmits the same change request. The request retains its ID and discussion history; an operation receipt makes retries idempotent.
12. If the main branch head moved since the request's original base, resubmission is marked conflicted. The contributor must start from the latest main revision; no owner content is overwritten.
13. A successful owner merge creates an immutable version/commit and updates the main Brain atomically. Rejected or unmerged branches remain separate and do not alter main.
14. Notifications and the collaboration activity trail record invitations, suggestions, reviews, merges, requests for clarification and revocations.

Never silently merge an expert's edits into the owner's main Brain. A contributor cannot approve their own merge by default.

## 6. Change integrity and conflict handling

- A branch records the exact main commit/revision from which it was created.
- Every branch commit is immutable and attributable to an authenticated user.
- Writes require an operation ID and an expected revision; retries must be idempotent.
- Main-branch merges use a transaction and compare the proposal's base with the current main revision.
- Non-overlapping node changes may be merged only when the server can prove they do not overwrite a newer main change.
- Same-node edits, deleted/changed references and graph-edge conflicts must be shown to the owner and resolved explicitly.
- Preserve node IDs where the semantic object is unchanged. When a fork requires new IDs, remap all graph references and retain fork lineage.
- Keep an auditable history of branch creation, commits, change requests, review decisions and merges.
- Brain completeness is not a precondition for contribution. Incomplete and unresolved nodes are valid collaboration targets.

## 7. Inspiration and problem resolution

Real Human Coordination should support more than editing:

- **Brain review:** identify missing context, unsupported assumptions, stale material, broken links and unresolved decisions.
- **Inspiration:** suggest alternative approaches, related Brains, research directions, examples and learning pathways. Suggestions must be labelled as suggestions, not verified facts.
- **Problem-solving:** create an actionable plan with questions, evidence needed, candidate solutions, implementation steps and an outcome to verify.
- **Expert feedback:** contextual comments attached to a Brain/node or change request, rather than detached chat alone.
- **Progress:** show open questions, proposed changes, requests for clarification, accepted changes and verified outcomes.

Where existing messaging and notifications support the workflow, reuse them. Do not add a parallel notification or chat system. Do not fabricate expertise, references, evidence, project outcomes or certainty.

## 8. Expert identity and assessment

Keep credential verification separate from task-specific capability assessment.

- The existing expert credential application/review flow can remain for credentials that genuinely require documentary verification.
- Automated, task-specific evidence assessment remains the preferred normal capability-assessment path; routine manual review must not be required for every user or task.
- A verified credential is not blanket authority over every Brain domain.
- A capability estimate is scoped to a competency and evidence provenance; it is not a truth score or universal expert label.
- Users can inspect and revoke access regardless of an expert's credential status.

## 9. Data and API design requirements

The current database must be reconciled before any migration is finalized or applied. The repository's current `brains` and `brain_nodes` foundation uses text IDs; do not copy a proposal that assumes UUID Brain IDs.

The eventual additive server model must support, at minimum:

- per-Brain access grants (owner, grantee, permission, state, scope, created/revoked/expiry times);
- a server-authoritative repository head and immutable commits/snapshots;
- branch records with creator, base commit, head commit and lifecycle state;
- change requests with source/target branch, base/head revisions, status and reviewer;
- contextual review comments and operation receipts;
- atomic compare-and-swap commits and merges;
- private attachment authorization and notification events.

All reads and writes go through verified Supabase Auth identity and centralized server authorization. The API currently uses service-role Supabase access in places, so route-level authorization must be explicit; browser-supplied owner IDs or permission levels are never trusted. Do not assume that the mentorship feature flag or a public expert profile proves Brain access.

Do not apply a new migration until the primary schema, migration ledger, effective grants, policies, triggers, RPC definitions and backup/restore state are reconciled. Staging is not a substitute for primary.

## 10. Implementation fragments and acceptance tests

### F1 — Correct the product and surface audit (repository-only)

Preserve Stories and Real Human Coordination in navigation/product scope. Distinguish existing local branch UI from actual shared collaboration. Remove misleading placeholder commit hashes, fake authors and success-style toasts from actions that do not perform a server operation; explain the current state without deleting the capability.

**Accept:** no product document describes Real Human Coordination as a feature to delete; no fake metadata/action claims remain in the inspected Brain collaboration surface.

### F2 — Durable Brain repository foundation (repository work first; database gate for activation)

Design and test revisioned Brain snapshots and operation receipts using the existing Brain/Node model. Preserve offline local editing, but never confuse local-only data with cloud-synced data. Reconcile the blocked cloud-save endpoint and legacy snapshot writer before enabling collaborative writes.

**Accept:** owner-only saves are atomic, versioned, idempotent and conflict-aware; failures preserve local edits; two devices do not silently overwrite each other.

### F3 — Library access grants (database and connected-auth gate)

Add owner-created, per-Brain grants with explicit view/comment/contribute/review rights, expiry and revocation. Reuse existing expert/mentor identity and connection data only after proving its current schema and canonical user identity.

**Accept:** account B cannot see a private Brain before a grant; a grant exposes only selected Brains; view/comment users cannot write; revoked access is denied on subsequent requests; unauthorized attachment reads are denied.

### F4 — Shared branches and immutable commits (database gate)

Extend the existing Brain branch/version concepts into the server repository. Do not create a new frontend-only store or pretend IndexedDB is shared.

**Accept:** a contributor can branch from a known revision and submit an immutable commit; main remains unchanged until owner merge; operation retries do not duplicate commits.

### F5 — Change requests, diffs and review (repository work in place; database gate remains)

The repository contains authenticated routes/client methods and owner UI for change-request listing/detail, node additions/changes/removals, contextual comments, request-changes, reject, owner-authorized merge and contributor resubmission after requested changes. Resubmission updates the original request only when a new branch commit exists and the original main base is still current. It preserves discussion history and uses operation receipts; a moved main head returns a conflict.

**Accept:** independent contributors cannot overwrite each other; rejected/unmerged changes never alter main; requested changes can be resubmitted on the same request; duplicate retries do not create duplicate requests; stale base returns a reviewable conflict; approved merges produce one traceable revision. Verify all of this against the reviewed migration and two real Supabase Auth accounts before release.

### F6 — Expert guidance and inspiration (partially implemented; automation remains open)

The owner review panel now offers structured starters for gaps to investigate, alternative approaches, evidence/source requests and next actions. Reviewers can attach feedback to a specific node in the proposed Brain snapshot; the API and SQL retain the node ID with the comment. Free-form feedback remains available so experts can explain context and inspire new directions. These are human-authored suggestions, not generated expertise claims.

Still open: richer evidence/source objects, explicit uncertainty/provenance fields, contributor-side suggestion triage and any automated gap-detection assistant. Any future AI recommendations must be labelled, editable, source-aware and incapable of committing changes automatically.

**Accept:** suggestions are attached to the relevant Brain/node/request, sources and uncertainty are preserved, and AI output never commits changes automatically.

### F7 — End-to-end privacy and release verification (connected staging gate)

Use at least two ordinary Supabase Auth accounts (owner and expert), with anon and unauthorized third-user cases. Verify read, comment, branch, commit, change request, diff, merge, conflict, revocation, attachment access and notification paths through the deployed API—not service-role test shortcuts alone.

**Accept:** access-matrix tests pass, no private library data leaks through list/detail/search/cache/attachment paths, and restore/rollback has been rehearsed before database rollout.

## 11. Required test matrix

- No grant: expert cannot list or read owner's private Brain.
- View grant: expert can read the selected Brain, but cannot comment or contribute.
- Comment grant: comments work; Brain content remains unchanged.
- Contribute grant: expert can create a branch and change request; main remains unchanged.
- Changes requested: original contributor must commit a new revision before resubmitting the same request; its ID and discussion are retained.
- Stale resubmission: when main has moved, the request becomes conflicted and cannot replace newer owner content.
- Reviewer: can inspect and comment on a proposal; cannot merge without owner authority.
- Owner merge: merge creates one atomic revision and preserves attribution.
- Concurrent merge: stale base is rejected or produces an explicit conflict; never silently overwrites main.
- Revocation: subsequent reads, writes, branch fetches and attachment retrieval are denied.
- Cross-user isolation: one expert cannot enumerate another owner's Brains or infer private item titles/counts.
- Offline: local draft remains intact and is not shown as shared until server confirmation.
- Retry: repeated operation IDs return the original result without duplicate commits/comments/notifications.
- Expert disconnect: mentorship completion/decline does not silently grant or retain broad access; the owner can revoke grants independently.
- Stories regression: existing Stories composer/media/preview behavior remains unchanged by this work.

## 12. Explicit current blockers

The direct expert collaboration feature now has a substantial repository implementation, but it is not a released/live multi-user system:

- The legacy `POST /api/brains` snapshot writer remains intentionally disabled with HTTP 503. A device-only Brain has a replacement owner-triggered save path through `PUT /api/brains/:id/snapshot`: the client reads the owner-only revision, performs a compare-and-swap save, stores the confirmed revision locally, then initializes and syncs the shared repository. This sequence is covered by repository/HTTP/synthetic PostgreSQL tests. The configuration and database gates remain default-off, and it has not been exercised against connected Supabase; therefore a local Brain cannot yet be shared in the deployed product. Private attachments are rejected rather than copied.
- The grant/access and Git SQL files remain proposals. No migration has been applied to staging or primary, and the code/database feature gates remain false.
- The primary Supabase catalog and migration-history reads still time out. The primary schema, grants and RPC signatures have not been reconciled for proposals `0028_brain_snapshot_cas_v1.sql`, `brain_collaboration_access_v1.sql` and `brain_collaboration_git_v1.sql`. Staging is not a substitute.
- No backup/restore rehearsal or connected Supabase/PostgREST tests with an owner, expert, read-only user and unauthorized third account have been completed. Synthetic PGlite tests are not proof of deployed RLS/service-role behavior.
- The contributor editor currently supports curated Brain title/description, question/outcome text, next steps, root selection and node links. It does not yet expose every advanced BrainStudio control, skills/habits, private attachments or full graph-layout editing. Those must be added deliberately without leaking unrelated library records.
- Shared snapshots intentionally exclude private attachment payloads. A separate signed-media path with current grant/expiry authorization is required before an expert can inspect private library files or attachments.
- The Ask Community / attached Brain path is not wired to these permissions/branches yet. A post's `brainId` reference is not access authority; the owner must explicitly share a safe Brain projection before external contributors can read or propose edits.
- The collaborator review view in `Shared with me` now supports proposal inspection and contextual comments for `comment`, `contribute` and `review` grants. It does not grant decision or merge authority; the owner alone can request changes, reject or merge. Reviewers cannot submit commits unless separately granted `contribute`.
- Inspiration/gap-analysis guidance is still an interaction design requirement rather than a validated expert-assist service. The UI lets a contributor explain their suggested improvements; automated suggestions must preserve provenance, uncertainty and human approval.
- The local IndexedDB repository remains distinct from cloud commits. An owner-triggered cloud save now has a default-off CAS code path and tests, but it has not been run against a connected Supabase project. The local Brain editor still needs complete branch-aware loading/saving; local branch labels are not shared server branches.
- The owner main-sync SQL and endpoint have synthetic PostgreSQL and HTTP regression coverage. Exact PR-head `98cfd36` verification passed lint, typecheck, unit/integration tests, dependency audit, production build, Chromium/Firefox/WebKit E2E, PostgreSQL 17 independent-connection concurrency and Docker build/runtime smoke in PR CI run #3051. The push run #3050 passed lint/typecheck/tests/audit/build and PostgreSQL concurrency; browser E2E was still running at the last check. This validates repository code and disposable test infrastructure only. No connected Supabase migration, two-account acceptance test or deployment has occurred.
- The CAS snapshot currently excludes private attachments and supports the curated Brain metadata plus node skill/habit references and graph fields. Full advanced BrainStudio controls, richer graph editing and signed private-media upload/read remain outside this version.

Keep collaborative cloud writes, branch creation and owner merges disabled until schema reconciliation, backup/restore, reviewed migrations, connected access-matrix tests and an exact-head full CI pass are complete. The repository code paths are implemented behind default-off gates; that is not evidence that a deployed service accepts them. Stories is preserved and remains separate. This is a release gate, not a cancellation of Real Human Coordination.

## 13. Stories preservation decision

Stories is an existing product feature and is outside the Real Human Coordination redesign. Preserve its current composer, media attachment, preview, expiry and existing implementation. Do not remove Stories, replace its UI, or use it as a reason to defer the independent expert/Brain collaboration work. Any separate shared-Story deployment gate must be reported independently and must not be described as a failure of the Stories product concept.

## 14. Product acceptance statement

Real Human Coordination is successful when a person can deliberately connect an expert to selected Brain-library material, receive useful feedback and inspiration, collaborate on an isolated branch, review concrete changes, and merge only the improvements they approve—with permissions, provenance, privacy, conflict handling and history intact.

The feature is not complete merely because an expert profile, mentorship request, local branch, or "Review Diffs" button exists.
