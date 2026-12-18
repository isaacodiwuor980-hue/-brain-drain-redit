# Real Human Coordination v1 — release contract

## Product boundary

Real Human Coordination is an owner-controlled collaboration workflow for an individual Brain, not blanket access to the owner's entire library.

1. The owner selects one Brain and one verified, public expert.
2. The owner grants exactly one permission: `view`, `comment`, `contribute`, or `review`, optionally with an expiry.
3. The expert sees only that Brain's approved text snapshot and graph structure.
4. The expert works on a separate durable branch. Commits are immutable and idempotent.
5. The expert opens a change request. The owner reviews and alone can merge it into the canonical Brain.
6. The owner can revoke access. Subsequent reads and writes are denied.
7. Every grant, revocation, commit, review and merge has a durable audit/operation receipt.

## Privacy and integrity

- Supabase Auth UUID is the only identity. No Firebase subject or secondary identity mapping is used.
- All mutation/read RPCs are service-role-only. The API server verifies the Supabase session, resolves the authenticated UUID, and supplies that actor ID.
- The database checks Brain ownership, verified expert identity, active grant, permission, expiry, branch ownership, expected head, and owner-only merge.
- Revocation is checked at every server-side read/write boundary; it is not a UI-only hide.
- Snapshot writes use compare-and-swap revision checks and durable idempotency receipts.
- Private attachments are not included in v1. If a Brain contains attachments, the UI blocks sharing rather than uploading private media without a dedicated storage authorization and cleanup lifecycle.
- No whole-library grant is created. Access is per Brain and explicitly scoped.

## Release controls

The following remain false by default and must stay false until the primary-derived backup/restore rehearsal and final release review are complete:

- Source gate: `CONTENT_RELEASE_GATES.brainSnapshotCas`
- Source gate: `CONTENT_RELEASE_GATES.brainCollaboration`
- Server env: `SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED`
- Server env: `SUPABASE_BRAIN_COLLABORATION_ENABLED`
- Database flags: `brain_snapshot_cas_v1`, `brain_collaboration_v1`

The UI and API can be merged while disabled. This does not make the feature live.

## Verification completed

The combined snapshot-CAS, access-grant and Git-collaboration SQL was executed against both connected Supabase projects inside rollback transactions. Synthetic two-account acceptance tests passed on both:

- Owner grants a verified expert `contribute` access.
- Expert reads only the granted Brain.
- Expert creates a branch, appends an immutable commit and opens a change request.
- An unrelated account cannot create a branch.
- The expert cannot merge their own change request.
- The owner merges; canonical Brain content and revision update.
- Owner revokes the grant; the expert's next read is denied.

All synthetic users, experts, Brains, nodes, branches, commits, requests and grants were rolled back. No real user rows were changed.

## Remaining before activation

- Complete a restorable primary backup or disposable primary-derived branch.
- Rehearse rollback/restore and apply the migration through the reconciled migration process.
- Run the committed PGlite integration tests and API HTTP tests in CI.
- Validate the full UI with two real test accounts and a verified expert record.
- Confirm attachment blocking, expiry, revocation, branch conflict and retry behavior.
- Only then consider enabling the release gates in a separate reviewed change.
