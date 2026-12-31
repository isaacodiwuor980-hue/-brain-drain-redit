import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({ open: false, rpc: vi.fn() }));
vi.mock("../lib/supabase", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  supabase: { rpc: state.rpc, isConfigured: () => true },
}));
vi.mock("../lib/circle-release-gates", () => ({
  CIRCLE_RELEASE_GATES: { get subCircles() { return state.open; } },
}));
vi.mock("../lib/circle-route-helpers", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireSharedCircles: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../middleware/auth", () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity: (req: { mappedUserId?: string }, _res: unknown, next: () => void) => {
    req.mappedUserId = "me";
    next();
  },
}));

import { SupabaseError } from "../lib/supabase";
import router from "./sub-circles";

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { state.open = true; state.rpc.mockReset(); });

const send = (path: string, body?: unknown, method = body ? "POST" : "GET") =>
  fetch(`${base}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });

const member = "00000000-0000-4000-8000-00000000000a";
const sub = "00000000-0000-4000-8000-00000000000b";

describe("sub-circle routes", () => {
  it("stay closed behind their release gate", async () => {
    state.open = false;
    const response = await send("/communities/c1/sub-circles");
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("acts as the signed-in member, never a user named in the body", async () => {
    state.rpc.mockResolvedValue(sub);
    const response = await send("/communities/c1/sub-circles/join", {});
    expect(await response.json()).toEqual({ subCircleId: sub });
    expect(state.rpc).toHaveBeenCalledWith("join_sub_circle_v1", {
      p_community_id: "c1", p_actor_id: "me", p_sub_circle_id: null, p_language: null,
    });
  });

  it("only allows a 1 or 3 day restriction", async () => {
    const response = await send(`/communities/c1/sub-circles/${sub}/restrictions`, {
      userId: member, kind: "ban", days: 30, reason: "spam",
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("explains the monthly switch limit", async () => {
    state.rpc.mockRejectedValue(new SupabaseError("limit", 400, JSON.stringify({ code: "54000" })));
    const response = await send("/communities/c1/sub-circles/join", { subCircleId: sub });
    expect(response.status).toBe(429);
  });
});
