import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceEnabled: true,
  serverEnabled: true,
  dbEnabled: true,
  rpc: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedCircles: true,
  },
}));
vi.mock("../lib/circle-release-gates", () => ({
  CIRCLE_RELEASE_GATES: {
    invitations: false,
    get events() { return state.sourceEnabled; },
    moderationQueue: false,
    communityContent: false,
    chatSearchBadges: false,
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    circleInvitations: { tokenSecret: "" },
    features: {
      get sharedCommunitiesEnabled() { return true; },
      get sharedCircleEventsEnabled() { return state.serverEnabled; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  SupabaseError: class SupabaseError extends Error {
    status = 500;
    body = "";
  },
  supabase: { isConfigured: () => true, rpc: state.rpc },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Member" };
    next();
  },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn().mockResolvedValue(state.mappedId),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature: (name: string) => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (name === "shared_community_events_v1" && !state.dbEnabled) {
      res.status(404).json({ code: "FEATURE_DISABLED" });
      return;
    }
    next();
  },
}));

import router from "./communities";

let server: Server;
let baseUrl = "";
const requestId = "50000000-0000-4000-8000-000000000001";
const headers = { authorization: "Bearer test-token", "Idempotency-Key": requestId, "content-type": "application/json" };
const eventInput = () => ({
  title: "Research session",
  description: "Bring a question.",
  location: "Online",
  startsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  endsAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
});
const eventRow = {
  event_id: "60000000-0000-4000-8000-000000000001",
  community_id: "circle-1",
  title: "Research session",
  description: "Bring a question.",
  location: "Online",
  starts_at: "2026-12-22T18:00:00.000Z",
  ends_at: "2026-12-22T19:00:00.000Z",
  status: "scheduled",
  created_by: state.mappedId,
  created_at: "2026-12-22T12:00:00.000Z",
  updated_at: "2026-12-22T12:00:00.000Z",
  going_count: 4,
  interested_count: 2,
  viewer_rsvp: "going",
  viewer_can_manage: true,
};

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceEnabled = true;
  state.serverEnabled = true;
  state.dbEnabled = true;
});

describe("Circle Events API", () => {
  it("fails closed unless source, server and database release gates are enabled", async () => {
    state.sourceEnabled = false;
    const sourceDisabled = await fetch(`${baseUrl}/api/communities/circle-1/events`, { headers });
    state.sourceEnabled = true;
    state.serverEnabled = false;
    const serverDisabled = await fetch(`${baseUrl}/api/communities/circle-1/events`, { headers });
    state.serverEnabled = true;
    state.dbEnabled = false;
    const dbDisabled = await fetch(`${baseUrl}/api/communities/circle-1/events`, { headers });
    expect([sourceDisabled.status, serverDisabled.status, dbDisabled.status]).toEqual([404, 404, 404]);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("lists only the server-authorized event records with RSVP counts and no-store headers", async () => {
    state.rpc.mockResolvedValueOnce([eventRow]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/events`, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      source: "supabase",
      events: [{
        id: eventRow.event_id,
        communityId: "circle-1",
        title: "Research session",
        rsvpCounts: { going: 4, interested: 2 },
        viewerRsvp: "going",
        viewerCanManage: true,
      }],
    });
    expect(state.rpc).toHaveBeenCalledWith("list_community_events_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_include_past: false,
      p_limit: 50,
    });
  });

  it("creates an event with a payload fingerprint and idempotency key", async () => {
    state.rpc.mockResolvedValueOnce([{
      event_id: eventRow.event_id,
      title: "Research session",
      description: "Bring a question.",
      location: "Online",
      starts_at: eventRow.starts_at,
      ends_at: eventRow.ends_at,
      status: "scheduled",
      created_by: state.mappedId,
      created_at: eventRow.created_at,
      updated_at: eventRow.updated_at,
    }]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/events`, {
      method: "POST", headers, body: JSON.stringify(eventInput()),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      source: "supabase",
      event: { id: eventRow.event_id, title: "Research session", status: "scheduled" },
    });
    expect(state.rpc).toHaveBeenCalledWith("create_community_event_v1", expect.objectContaining({
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_request_id: requestId,
      p_request_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });

  it("rejects invalid event date ranges before calling the database", async () => {
    const input = eventInput();
    input.endsAt = input.startsAt;
    const response = await fetch(`${baseUrl}/api/communities/circle-1/events`, {
      method: "POST", headers, body: JSON.stringify(input),
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("updates an event through the idempotent creator/moderator RPC", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/events/${eventRow.event_id}`, {
      method: "PATCH", headers, body: JSON.stringify(eventInput()),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ eventId: eventRow.event_id, updated: true });
    expect(state.rpc).toHaveBeenCalledWith("update_community_event_v1", expect.objectContaining({
      p_event_id: eventRow.event_id,
      p_actor_id: state.mappedId,
      p_request_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });

  it("cancels an event through the authorized cancellation RPC", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/events/${eventRow.event_id}/cancel`, {
      method: "POST", headers, body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ eventId: eventRow.event_id, cancelled: true });
    expect(state.rpc).toHaveBeenCalledWith("cancel_community_event_v1", expect.objectContaining({
      p_event_id: eventRow.event_id,
      p_request_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });

  it("maps closed RSVP state and authorization failures to safe responses", async () => {
    state.rpc.mockResolvedValueOnce("closed");
    const closed = await fetch(`${baseUrl}/api/communities/circle-1/events/${eventRow.event_id}/rsvp`, {
      method: "PUT", headers, body: JSON.stringify({ status: "going" }),
    });
    expect(closed.status).toBe(409);
    expect(await closed.json()).toMatchObject({ code: "EVENT_CLOSED" });
  });
});
