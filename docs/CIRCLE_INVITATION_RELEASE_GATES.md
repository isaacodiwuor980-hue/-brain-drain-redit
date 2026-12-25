# Circle invitation release gates

Status: implementation candidate only; not enabled in production.

## Implemented in this change

- HMAC-derived, high-entropy invitation tokens; only SHA-256 token hashes are stored.
- Optional account-targeted invitations, bounded uses (1–50), expiry (1–90 days), revocation, preview, and acceptance.
- Idempotency keys on invitation creation, revocation, and acceptance.
- Server-owned invitation tables with RLS enabled and no direct browser/service-role table grants.
- Security-definer RPCs that re-check Circle membership/admin capability, lock the Circle and invitation rows, and write audit receipts in the same transaction.
- Private Circle catalogue and detail reads return a private Circle only to an active member.
- Admin UI for issuing, listing, and revoking links; Circle page preview and acceptance flow. Bearer tokens are placed in URL fragments, removed from browser history immediately, and sent only in no-store POST bodies.
- Cloudflare Worker secret plumbing for `CIRCLE_INVITATION_TOKEN_SECRET`.

## Hard-off interlocks

All of these must be enabled deliberately after acceptance tests pass:

1. Source release gate `CONTENT_RELEASE_GATES.sharedCircleInvitations`.
2. Worker/server variable `SUPABASE_SHARED_CIRCLE_INVITATIONS_ENABLED`.
3. Supabase `server_feature_flags.shared_community_invitations_v1`.
4. Browser visibility flag `VITE_ENABLE_SHARED_CIRCLE_INVITATIONS`.
5. Existing shared Circle source, server and database gates.

The committed defaults remain false. Do not enable a browser flag by itself.

## Required before production activation

- Apply the complete migration chain only after a verified database backup and isolated restore, then validate it on a disposable/staging database with the exact migration ledger.
- Run PostgreSQL integration tests against the real migration chain, including concurrent acceptance at the last available use, duplicate idempotency requests, replay by another account, target-user mismatch, expired/revoked/exhausted links, banned users, and inactive prior memberships.
- Run signed-JWT tests with two or more accounts for invitation creation, listing, revocation, acceptance, private Circle discovery, direct Circle reads, and member-list reads.
- Verify Owner, Co-Owner, Admin, Moderator, Curator and Steward capability boundaries against the canonical governance migration. A role label alone must never grant invitation authority.
- Verify invitation token redaction from logs, analytics, traces, error reports, browser history, and referrer headers (the UI uses URL fragments to avoid HTTP request and Referer exposure).
- Add and verify server-side membership enforcement for every private Circle content surface (posts, comments, files, media, events, chat, search, and notifications). The current Circle discussion/check-in/library paths are not a complete shared private-content implementation.
- Confirm that revoked/expired invitations cannot be used to regain access after membership removal or ban.
- Verify API rate limiting and abuse controls for invitation preview/accept endpoints.
- Confirm Cloudflare Worker runtime compatibility and Free-plan resource budgets using CI smoke tests and representative load; no deployment or paid upgrade is implied by this PR.

Until every item above is accepted, private shared Circles and invitation routes remain disabled by the source gate even if environment variables are set.
