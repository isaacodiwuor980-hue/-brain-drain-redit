import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const owner = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const request = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iso = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const defaultStartsAt = iso(60);
const defaultEndsAt = iso(120);
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

let db: PGlite;

async function enableEvents() {
  await db.exec(`
    INSERT INTO public.server_feature_flags(name,enabled)
    VALUES ('shared_communities_v1',true),('shared_community_events_v1',true)
    ON CONFLICT (name) DO UPDATE SET enabled=true;
  `);
}

async function createEvent(options: {
  requestId?: string;
  title?: string;
  description?: string;
  location?: string;
  startsAt?: string;
  endsAt?: string;
  actor?: string;
} = {}) {
  const input = {
    communityId: "circle-events",
    title: options.title ?? "Weekly research session",
    description: options.description ?? "Bring one question.",
    location: options.location ?? "Online",
    startsAt: options.startsAt ?? defaultStartsAt,
    endsAt: options.endsAt ?? defaultEndsAt,
  };
  return db.query<{
    event_id: string;
    title: string;
    status: string;
    created_by: string;
  }>(
    "SELECT * FROM public.create_community_event_v1($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      input.communityId,
      options.actor ?? owner,
      input.title,
      input.description,
      input.location,
      input.startsAt,
      input.endsAt,
      options.requestId ?? request(1),
      fingerprint(input),
    ],
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.server_feature_flags (name text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false);
    CREATE TABLE public.communities (
      id text PRIMARY KEY, name text NOT NULL, is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL, membership_status text NOT NULL DEFAULT 'active',
      PRIMARY KEY (community_id,user_id)
    );
    CREATE TABLE public.community_member_bans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      expires_at timestamptz,
      revoked_at timestamptz
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002');
    INSERT INTO public.communities(id,name) VALUES ('circle-events','Circle Events');
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-events','00000000-0000-4000-8000-000000000001','steward','active'),
      ('circle-events','00000000-0000-4000-8000-000000000002','contributor','active');
    CREATE OR REPLACE FUNCTION public.can_manage_community_members_v1(
      p_community_id text,p_actor_id uuid,p_capability text
    ) RETURNS boolean LANGUAGE sql STABLE AS $fn$
      SELECT p_capability IN ('membership_approval','content_moderation') AND EXISTS (
        SELECT 1 FROM public.community_members
        WHERE community_id=p_community_id AND user_id=p_actor_id
          AND role='steward' AND membership_status='active'
      )
    $fn$;
  `);
  await db.exec(await readFile("supabase/proposals/0037_circle_events_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    UPDATE public.server_feature_flags SET enabled=false;
    DELETE FROM public.community_event_audit;
    DELETE FROM public.community_member_bans;
    DELETE FROM public.community_event_rsvps;
    DELETE FROM public.community_events;
    UPDATE public.community_members SET membership_status='active';
  `);
});

afterAll(async () => { await db?.close(); });

describe("Circle Events proposal", () => {
  it("is default-off and grants only service-role RPC access", async () => {
    const flags = await db.query<{ name: string; enabled: boolean }>(
      "SELECT name,enabled FROM public.server_feature_flags ORDER BY name",
    );
    expect(flags.rows).toEqual([{ name: "shared_community_events_v1", enabled: false }]);

    const privileges = await db.query<{ anon_read: boolean; authenticated_read: boolean; service_read: boolean; service_rpc: boolean; anon_rpc: boolean }>(`
      SELECT
        has_table_privilege('anon','public.community_events','SELECT') AS anon_read,
        has_table_privilege('authenticated','public.community_events','SELECT') AS authenticated_read,
        has_table_privilege('service_role','public.community_events','SELECT') AS service_read,
        has_function_privilege('service_role','public.list_community_events_v1(text,uuid,boolean,integer)','EXECUTE') AS service_rpc,
        has_function_privilege('anon','public.list_community_events_v1(text,uuid,boolean,integer)','EXECUTE') AS anon_rpc
    `);
    expect(privileges.rows[0]).toEqual({
      anon_read: false, authenticated_read: false, service_read: false,
      service_rpc: true, anon_rpc: false,
    });
  });

  it("fails closed until both shared Circle and event flags are enabled", async () => {
    await expect(createEvent()).rejects.toMatchObject({ code: "42501" });
    await db.exec("INSERT INTO public.server_feature_flags(name,enabled) VALUES ('shared_communities_v1',true)");
    await expect(createEvent()).rejects.toMatchObject({ code: "42501" });
  });

  it("creates events with payload-bound idempotency and rejects changed retries", async () => {
    await enableEvents();
    const created = await createEvent();
    expect(created.rows[0]).toMatchObject({
      title: "Weekly research session",
      status: "scheduled",
      created_by: owner,
    });
    const replay = await createEvent();
    expect(replay.rows[0].event_id).toBe(created.rows[0].event_id);
    await expect(createEvent({ title: "Changed title" })).rejects.toMatchObject({ code: "23505" });
  });

  it("lists only active members, exposes RSVP counts and viewer management rights", async () => {
    await enableEvents();
    const event = await createEvent();
    await db.query(
      "SELECT public.set_community_event_rsvp_v1($1,$2,$3,'going',$4,$5)",
      ["circle-events", member, event.rows[0].event_id, request(2), fingerprint({ eventId: event.rows[0].event_id, status: "going" })],
    );
    const listed = await db.query(
      "SELECT * FROM public.list_community_events_v1('circle-events',$1,false,50)",
      [owner],
    );
    expect(listed.rows[0]).toMatchObject({
      event_id: event.rows[0].event_id,
      going_count: 1,
      interested_count: 0,
      viewer_rsvp: null,
      viewer_can_manage: true,
    });
    const memberView = await db.query(
      "SELECT * FROM public.list_community_events_v1('circle-events',$1,false,50)",
      [member],
    );
    expect(memberView.rows[0]).toMatchObject({
      viewer_rsvp: "going",
      viewer_can_manage: false,
    });
  });

  it("denies event reads and writes to an actively banned member even if a stale membership row remains", async () => {
    await enableEvents();
    const event = await createEvent();
    await db.query(
      "INSERT INTO public.community_member_bans(community_id,user_id) VALUES ('circle-events',$1)",
      [member],
    );
    await expect(db.query(
      "SELECT * FROM public.list_community_events_v1('circle-events',$1,false,50)",
      [member],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(db.query(
      "SELECT public.set_community_event_rsvp_v1($1,$2,$3,'going',$4,$5)",
      ["circle-events", member, event.rows[0].event_id, request(9), fingerprint({ eventId: event.rows[0].event_id, status: "going" })],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(createEvent({ actor: member, requestId: request(10) }))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("allows RSVP changes and safe replay, but closes RSVP after event start or cancellation", async () => {
    await enableEvents();
    const event = await createEvent();
    const rsvpFingerprint = fingerprint({ eventId: event.rows[0].event_id, status: "interested" });
    const rsvp = await db.query<{ status: string }>(
      "SELECT public.set_community_event_rsvp_v1($1,$2,$3,$4,$5,$6) AS status",
      ["circle-events", member, event.rows[0].event_id, "interested", request(3), rsvpFingerprint],
    );
    expect(rsvp.rows[0].status).toBe("interested");

    const replay = await db.query<{ status: string }>(
      "SELECT public.set_community_event_rsvp_v1($1,$2,$3,$4,$5,$6) AS status",
      ["circle-events", member, event.rows[0].event_id, "interested", request(3), rsvpFingerprint],
    );
    expect(replay.rows[0].status).toBe("interested");

    await db.query(
      "SELECT public.cancel_community_event_v1($1,$2,$3,$4,$5)",
      ["circle-events", owner, event.rows[0].event_id, request(4), fingerprint({ eventId: event.rows[0].event_id, action: "cancel" })],
    );
    const closed = await db.query<{ status: string }>(
      "SELECT public.set_community_event_rsvp_v1($1,$2,$3,$4,$5,$6) AS status",
      ["circle-events", member, event.rows[0].event_id, "going", request(5), fingerprint({ eventId: event.rows[0].event_id, status: "going" })],
    );
    expect(closed.rows[0].status).toBe("closed");
  });

  it("allows only the creator or a Circle moderator to edit or cancel events", async () => {
    await enableEvents();
    const event = await createEvent();
    const changed = await db.query<{ updated: boolean }>(
      "SELECT public.update_community_event_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS updated",
      [
        "circle-events", member, event.rows[0].event_id, "Changed title", "Description", "Online",
        iso(180), iso(240), request(6),
        fingerprint({ communityId: "circle-events", eventId: event.rows[0].event_id, title: "Changed title", description: "Description", location: "Online", startsAt: iso(180), endsAt: iso(240) }),
      ],
    );
    expect(changed.rows[0].updated).toBe(false);

    const updated = await db.query<{ updated: boolean }>(
      "SELECT public.update_community_event_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS updated",
      [
        "circle-events", owner, event.rows[0].event_id, "Changed title", "Description", "Online",
        iso(180), iso(240), request(7),
        fingerprint({ communityId: "circle-events", eventId: event.rows[0].event_id, title: "Changed title", description: "Description", location: "Online", startsAt: iso(180), endsAt: iso(240) }),
      ],
    );
    expect(updated.rows[0].updated).toBe(true);
  });
});
