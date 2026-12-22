# Circle Events — implementation and release gates

**Status:** repository implementation candidate; production feature remains disabled.

## Implemented surface

- Group-style Circle navigation now includes an Events tab.
- Shared Circle members can create an event with title, description, location/meeting link, start and end times.
- Active members can RSVP as Going or Interested and withdraw with Not going.
- The event creator and Circle members with the server-side `content_moderation` capability can update or cancel events.
- The list returns RSVP counts and the viewer's RSVP/manage capability without exposing attendee identities.
- Event writes use idempotency keys plus request fingerprints; event and moderation actions produce append-only audit records.
- Event data is private to active Circle members. Anonymous, pending, removed, banned and non-member accounts do not receive event rows.
- Limits: 3–120 character title, 3,000 character description, 200 character location, start no more than two years ahead, maximum seven-day duration, and 50 events per page.

## Release interlocks

All of these must be enabled before the feature is available. They currently default to false:

1. Source gate: `CONTENT_RELEASE_GATES.sharedCircleEvents`.
2. API environment gate: `SUPABASE_SHARED_CIRCLE_EVENTS_ENABLED=false`.
3. Database gate: `server_feature_flags.shared_community_events_v1=false`.
4. Browser visibility gate: `VITE_ENABLE_SHARED_CIRCLE_EVENTS=false`.
5. Parent shared-Circles gates must also be enabled and accepted.

Cloudflare Worker configuration includes the server flag as false. Do not enable it by changing only the browser flag.

## Database and API

Migration: `supabase/migrations/20261222210000_circle_events_v1.sql`.

Service-role-only RPCs:

- `create_community_event_v1`
- `list_community_events_v1`
- `update_community_event_v1`
- `cancel_community_event_v1`
- `set_community_event_rsvp_v1`

API routes:

- `GET/POST /api/communities/:id/events`
- `PATCH /api/communities/:id/events/:eventId`
- `POST /api/communities/:id/events/:eventId/cancel`
- `PUT /api/communities/:id/events/:eventId/rsvp`

The three event tables have RLS enabled, direct table grants revoked from browser roles and `service_role`, and only the narrow RPCs are granted to `service_role`. The API repeats identity mapping, feature-gate and membership checks; SQL repeats the membership and authorization checks inside each transaction.

## Acceptance tests before enabling

- Apply the migration only after a verified full database/Auth/Storage backup and isolated restore.
- Run signed-JWT tests with two separate accounts: active member, non-member, pending member, removed member, banned member, creator and moderator.
- Confirm private-Circle event reads and RSVP writes are denied to non-members.
- Confirm creator-only update/cancel and moderator capability checks, including revoked/stale assignments.
- Confirm create/update/cancel/RSVP idempotency and payload-mismatch conflicts.
- Confirm event cancellation closes RSVP, event start closes RSVP, and stale event rows cannot be changed.
- Verify PostgREST grants, function owner/search_path, RLS state and no direct browser table access on both staging and primary.
- Measure Cloudflare Worker CPU and Durable Object usage with real preview traffic before production release.

## Known exclusions

This increment does not implement event notifications/reminders, attendee-name rosters, calendar export, recurring events, event image uploads, or a unified Circle activity feed. Those remain separate tasks. No connected Supabase migration or Cloudflare production deployment has been performed.
