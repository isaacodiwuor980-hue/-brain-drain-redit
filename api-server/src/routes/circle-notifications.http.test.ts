import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Circle notification list invariants:
 *   * entries are the outbox's rows for the verified uid — malformed or failed
 *     rows are dropped, never shown as delivered;
 *   * when no email transport is configured the response says so instead of
 *     implying the notifications will arrive;
 *   * nothing is served while the feature flag is off.
 */

const state = vi.hoisted(() => ({
  flag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
  transport: null as null | { send: (input: unknown) => Promise<void> },
}));

vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, getOne: async () => state.flag, rpc: state.rpc },
  SupabaseError: class MockSupabaseError extends Error {},
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth.uid) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    req.auth = { uid: state.auth.uid };
    next();
  },
}));

vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature:
    () => (req: express.Request, res: express.Response, next: express.NextFunction) => {
      void req;
      if (state.flag.enabled) {
        next();
        return;
      }
      res.status(404).json({ error: "Not found", code: "FEATURE_DISABLED" });
    },
}));

vi.mock("../lib/email", () => ({
  getEmailTransport: () => state.transport,
}));

const { default: router } = await import("./circle-notifications");

let server: Server;
let baseUrl = "";

const OWNER = "00000000-0000-4000-8000-00000000000a";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address === "object" && address) baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  state.flag.enabled = true;
  state.auth.uid = OWNER;
  state.rpc.mockReset();
  state.transport = null;
});

function list() {
  return fetch(`${baseUrl}/api/notifications/circle`);
}

describe("GET /api/notifications/circle", () => {
  it("is closed until the server feature flag is on", async () => {
    state.flag.enabled = false;
    expect((await list()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("asks for the signed-in owner's rows", async () => {
    state.rpc.mockResolvedValue([]);
    await list();
    expect(state.rpc.mock.calls[0][0]).toBe("list_circle_notifications_v1");
    expect(state.rpc.mock.calls[0][1]).toEqual({ p_owner: OWNER, p_limit: 50 });
  });

  it("reports delivery unavailable when no email provider exists", async () => {
    state.rpc.mockResolvedValue([]);
    const body = await (await list()).json();
    expect(body.delivery).toBe("unavailable");
    expect(body.deliveryReason).toMatch(/no email provider/iu);
    expect(body.entries).toEqual([]);
  });

  it("maps real rows and drops failed, unknown-kind and malformed ones", async () => {
    state.transport = { send: async () => undefined };
    state.rpc.mockResolvedValue([
      {
        id: "11111111-1111-4111-8111-111111111111",
        circle_id: "circle-1",
        kind: "circle_reply",
        created_at: "2026-12-17T09:00:00.000Z",
        status: "sent",
      },
      { id: "x", circle_id: "circle-1", kind: "circle_reply", status: "sent" },
      {
        id: "y",
        circle_id: "circle-2",
        kind: "nonsense",
        created_at: "2026-12-17T09:00:00.000Z",
        status: "sent",
      },
      {
        id: "z",
        circle_id: "circle-3",
        kind: "circle_reply",
        created_at: "2026-12-17T09:00:00.000Z",
        status: "failed",
      },
      null,
    ]);

    const body = await (await list()).json();
    expect(body.delivery).toBe("email");
    expect(body.entries).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        circleId: "circle-1",
        kind: "circle_reply",
        createdAt: "2026-12-17T09:00:00.000Z",
        status: "sent",
      },
    ]);
  });

  it("answers 503 when the outbox cannot be read", async () => {
    state.rpc.mockRejectedValue(new Error("down"));
    const response = await list();
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("CIRCLE_NOTIFICATIONS_UNAVAILABLE");
  });
});
