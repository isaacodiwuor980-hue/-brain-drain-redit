import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Profile-field audience route invariants:
 *   * the viewer is the verified uid — a caller cannot ask to be treated as the owner;
 *   * only the two enforceable audiences exist (no decorative "friends");
 *   * an unset field is reported as public, matching the client's assumption;
 *   * nothing is served while the feature flag is off.
 */

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  flag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get profileFieldVisibility() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get profileFieldVisibilityEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => true,
    getOne: async (_table: string, options: { filters?: { name?: string } }) => {
      const name = options?.filters?.name ?? "";
      if (name === "eq.profile_field_visibility_v1") return state.flag;
      return { enabled: false };
    },
    rpc: state.rpc,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(
      message: string,
      public status: number,
      public body?: unknown,
    ) {
      super(message);
    }
  },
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

const { SupabaseError } = await import("../lib/supabase");
const { default: router } = await import("./profile-fields");

const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

let server: Server;
let baseUrl = "";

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
  state.sourceGate = true;
  state.envGate = true;
  state.flag.enabled = true;
  state.auth.uid = OWNER;
  state.rpc.mockReset();
});

function get(path: string) {
  return fetch(`${baseUrl}/api${path}`);
}

function patch(path: string, body: unknown) {
  return fetch(`${baseUrl}/api${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("GET /api/profiles/:ownerId/fields", () => {
  it("is closed until source, env, and server feature flags are all enabled", async () => {
    state.sourceGate = false;
    state.envGate = true;
    state.flag.enabled = true;
    expect((await get(`/profiles/${OWNER}/fields`)).status).toBe(404);
    expect((await patch("/profiles/me/fields/location", { audience: "only_me" })).status).toBe(404);

    state.sourceGate = true;
    state.envGate = false;
    expect((await get(`/profiles/${OWNER}/fields`)).status).toBe(404);
    expect((await patch("/profiles/me/fields/location", { audience: "only_me" })).status).toBe(404);

    state.envGate = true;
    state.flag.enabled = false;
    const response = await get(`/profiles/${OWNER}/fields`);
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("passes the verified uid as the viewer, never a query-supplied one", async () => {
    state.rpc.mockResolvedValue({ owner_id: OWNER, is_owner: false, fields: {} });
    await get(`/profiles/${OWNER}/fields?viewer=${OWNER}&is_owner=true`);
    const args = state.rpc.mock.calls[0][1] as Record<string, unknown>;
    expect(args).toEqual({ p_owner: OWNER, p_viewer: OWNER });
  });

  it("returns only the audiences the product can enforce, with public as the default", async () => {
    state.rpc.mockResolvedValue({
      owner_id: OWNER,
      is_owner: true,
      fields: {
        location: { audience: "only_me", updated_at: "2026-12-17T09:00:00.000Z" },
        work: { audience: "public" },
      },
    });

    const response = await get(`/profiles/${OWNER}/fields`);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.audiences).toEqual(["public", "only_me"]);
    expect(body.defaultAudience).toBe("public");
    expect(body.isOwner).toBe(true);
    expect(body.fields).toEqual({
      location: { audience: "only_me", updatedAt: "2026-12-17T09:00:00.000Z" },
      work: { audience: "public" },
    });
  });

  it("drops rows it does not understand instead of inventing fields", async () => {
    state.rpc.mockResolvedValue({
      owner_id: OWNER,
      is_owner: false,
      fields: {
        location: { audience: "public" },
        secret_field: { audience: "public" },
        birthday: { audience: "friends" },
      },
    });

    const body = await (await get(`/profiles/${OWNER}/fields`)).json();
    expect(Object.keys(body.fields)).toEqual(["location"]);
  });

  it("rejects a malformed owner id and reports storage failures honestly", async () => {
    expect((await get("/profiles/not-a-uuid/fields")).status).toBe(400);

    state.rpc.mockRejectedValue(new SupabaseError("down", 500));
    const failed = await get(`/profiles/${OTHER}/fields`);
    expect(failed.status).toBe(503);
    expect((await failed.json()).code).toBe("PROFILE_FIELDS_UNAVAILABLE");
  });
});

describe("PATCH /api/profiles/me/fields/:field", () => {
  it("only accepts the two enforceable audiences", async () => {
    const friends = await patch("/profiles/me/fields/location", { audience: "friends" });
    expect(friends.status).toBe(400);
    expect((await friends.json()).code).toBe("INVALID_AUDIENCE");

    const extra = await patch("/profiles/me/fields/location", {
      audience: "public",
      ownerId: OTHER,
    });
    expect(extra.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects an unknown field", async () => {
    const response = await patch("/profiles/me/fields/favourite_colour", { audience: "public" });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("INVALID_FIELD");
  });

  it("writes for the signed-in owner only", async () => {
    state.rpc.mockResolvedValue({
      field: "location",
      audience: "only_me",
      updated_at: "2026-12-17T09:30:00.000Z",
    });

    const response = await patch("/profiles/me/fields/location", { audience: "only_me" });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      field: "location",
      audience: "only_me",
      updatedAt: "2026-12-17T09:30:00.000Z",
    });
    expect(state.rpc.mock.calls[0][1]).toEqual({
      p_owner: OWNER,
      p_field: "location",
      p_audience: "only_me",
    });
  });

  it("maps an inactive account to 403 and an unconfirmed write to 503", async () => {
    state.rpc.mockRejectedValue(
      new SupabaseError("denied", 400, JSON.stringify({ code: "42501" })),
    );
    const denied = await patch("/profiles/me/fields/location", { audience: "public" });
    expect(denied.status).toBe(403);

    state.rpc.mockResolvedValue(null);
    const pending = await patch("/profiles/me/fields/location", { audience: "public" });
    expect(pending.status).toBe(503);
    expect((await pending.json()).code).toBe("PROFILE_FIELDS_UNAVAILABLE");
  });
});
