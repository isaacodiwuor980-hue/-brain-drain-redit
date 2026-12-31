import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * HTTP contract for the mutual-match routes: full gate chain (source →
 * env → DB flag → auth → identity), deterministic ranking with reasons,
 * fail-closed candidate RPC, geo cell-only writes, bounded activity hours,
 * and the privacy rule that raw signals never serialize.
 */

const state = vi.hoisted(() => ({
  sourceGate: true,
  envGate: true,
  dbGate: true,
  authed: true,
  configured: true,
  mappedUser: "00000000-0000-4000-8000-000000000001",
  getOne: vi.fn(),
  get: vi.fn(),
  rpc: vi.fn(),
  updateMatchingIds: vi.fn(),
  handshakes: [] as Record<string, unknown>[],
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get mutualMatch() { return state.sourceGate; },
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get mutualMatchEnabled() { return state.envGate; } } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    getOne: state.getOne,
    get: state.get,
    rpc: state.rpc,
    updateMatchingIds: state.updateMatchingIds,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.header("x-test-supabase-subject")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.auth = { uid: req.header("x-test-supabase-subject")! };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.mappedUser) {
      res.status(403).json({ error: "Identity mapping required" });
      return;
    }
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedUser;
    next();
  },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature(name: string) {
    return (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (name !== "mutual_match_v1" || !state.dbGate) {
        res.status(404).json({ error: "Feature unavailable" });
        return;
      }
      next();
    };
  },
}));

import router from "./matches";

const me = "00000000-0000-4000-8000-000000000001";
const candidateA = "00000000-0000-4000-8000-00000000000a";
const candidateB = "00000000-0000-4000-8000-00000000000b";
const candidateC = "00000000-0000-4000-8000-00000000000c";

const callerRow = {
  id: me,
  username: "caller",
  display_name: "Caller",
  avatar_url: null,
  offers_tags: ["farming"],
  needs_tags: ["business"],
  h3_res8: "887a6e42ddfffff",
  h3_res6: "867f0000fffffff",
  comm_vector: [0.4, 0.2, 0.3, 0.9],
  hourly_activity: Array.from({ length: 24 }, (_, h) => (h === 9 ? 5 : 0)),
  trust_score: 0.6,
  mutual_match_opt_in: true,
  is_discoverable: true,
};

const candidateRows = [
  {
    // Two-way overlap + same cell → top match.
    id: candidateA,
    username: "amina",
    display_name: "Amina",
    avatar_url: "https://example.test/a.png",
    offers_tags: ["business"],
    needs_tags: ["farming"],
    h3_res8: "887a6e42ddfffff",
    h3_res6: "867f0000fffffff",
    comm_vector: [0.4, 0.2, 0.3, 0.9],
    hourly_activity: Array.from({ length: 24 }, (_, h) => (h === 9 ? 5 : 0)),
    trust_score: 0.7,
    mutual_match_opt_in: true,
    is_discoverable: true,
  },
  {
    // One-way overlap only, no cells.
    id: candidateB,
    username: "brian",
    display_name: "Brian",
    avatar_url: null,
    offers_tags: ["business"],
    needs_tags: [],
    h3_res8: null,
    h3_res6: null,
    comm_vector: null,
    hourly_activity: null,
    trust_score: 0.5,
    mutual_match_opt_in: true,
    is_discoverable: true,
  },
  {
    // No overlap, no cells → low but valid.
    id: candidateC,
    username: "chi",
    display_name: "Chi",
    avatar_url: null,
    offers_tags: [],
    needs_tags: [],
    h3_res8: null,
    h3_res6: null,
    comm_vector: null,
    hourly_activity: null,
    trust_score: 0.5,
    mutual_match_opt_in: true,
    is_discoverable: true,
  },
];

const callerPersonality = {
  user_id: me,
  openness: 3,
  conscientiousness: 4,
  extraversion: 3,
  agreeableness: 4,
  neuroticism: 2,
};

const candidatePersonalities = [
  { user_id: candidateA, openness: 3, conscientiousness: 4, extraversion: 3, agreeableness: 4, neuroticism: 2 },
  { user_id: candidateB, openness: 3, conscientiousness: 4, extraversion: 3, agreeableness: 4, neuroticism: 2 },
];

let server: Server;
let baseUrl = "";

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
  state.sourceGate = true;
  state.envGate = true;
  state.dbGate = true;
  state.authed = true;
  state.configured = true;
  state.mappedUser = me;

  state.handshakes = [];
  state.getOne.mockImplementation(async (table: string) => {
    if (table === "profiles") return callerRow;
    if (table === "personality_results") return callerPersonality;
    return null;
  });
  state.get.mockImplementation(async (table: string) => {
    if (table === "profiles") return candidateRows;
    if (table === "personality_results") return candidatePersonalities;
    if (table === "mutual_handshakes") return state.handshakes;
    return [];
  });
  state.rpc.mockImplementation(async (fn: string) => {
    if (fn === "mutual_match_candidates_v2") return [candidateA, candidateB, candidateC];
    if (fn === "bump_hourly_activity") return true;
    throw new Error(`Unexpected RPC ${fn}`);
  });
  state.updateMatchingIds.mockResolvedValue([me]);
});

function get(path: string, headers: Record<string, string> = {}) {
  return fetch(baseUrl + path, { headers: { "x-test-supabase-subject": me, ...headers } });
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(baseUrl + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-supabase-subject": me, ...headers },
    body: JSON.stringify(body),
  });
}

describe("business and customer", () => {
  it("tells a business that the person who needs its product is its customer", async () => {
    state.getOne.mockImplementation(async (table: string) =>
      table === "profiles" ? { ...callerRow, offers_tags: ["catering"], needs_tags: ["customers"] } : null);
    state.get.mockImplementation(async (table: string) =>
      table === "profiles" ? [{ ...candidateRows[2], offers_tags: [], needs_tags: ["catering"] }] : []);
    state.rpc.mockResolvedValue([candidateC]);
    const body = await (await get("/api/matches/daily")).json();
    expect(body.matches[0]).toMatchObject({ isMutual: true, youGet: ["customer"], theyGet: ["catering"] });
  });
});

describe("gate chain", () => {
  it("returns 404 FEATURE_DISABLED with no-store when the source gate is closed", async () => {
    state.sourceGate = false;
    const response = await get("/api/matches/daily");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Mutual matching is disabled", code: "FEATURE_DISABLED" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the environment flag is closed", async () => {
    state.envGate = false;
    expect((await get("/api/matches/daily")).status).toBe(404);
    expect((await post("/api/matches/geo", { lat: -1.28, lng: 36.81 })).status).toBe(404);
    expect((await post("/api/matches/activity", { hour: 9 })).status).toBe(404);
    expect((await post("/api/matches/handshake", { userId: candidateA })).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the server feature flag is off", async () => {
    state.dbGate = false;
    expect((await get("/api/matches/daily")).status).toBe(404);
    expect((await post("/api/matches/geo", { lat: -1.28, lng: 36.81 })).status).toBe(404);
    expect((await post("/api/matches/activity", { hour: 9 })).status).toBe(404);
    expect((await post("/api/matches/handshake", { userId: candidateA })).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires authentication before any handler work", async () => {
    const response = await get("/api/matches/daily", { "x-test-supabase-subject": "" });
    expect(response.status).toBe(401);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 403 MATCHING_CONSENT_REQUIRED across matching endpoints when caller has not opted in", async () => {
    state.getOne.mockResolvedValue({ ...callerRow, mutual_match_opt_in: false });
    for (const req of [
      () => get("/api/matches/daily"),
      () => post("/api/matches/geo", { lat: -1.28, lng: 36.81 }),
      () => post("/api/matches/activity", { hour: 9 }),
      () => post("/api/matches/handshake", { userId: candidateA }),
    ]) {
      const response = await req();
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("MATCHING_CONSENT_REQUIRED");
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 503 when Supabase is not configured", async () => {
    state.configured = false;
    expect((await get("/api/matches/daily")).status).toBe(503);
    expect((await post("/api/matches/geo", { lat: -1.28, lng: 36.81 })).status).toBe(503);
    expect((await post("/api/matches/activity", { hour: 9 })).status).toBe(503);
  });
});

describe("GET /matches/daily", () => {
  it("rejects out-of-range or non-integer limits", async () => {
    for (const limit of ["0", "26", "abc", "2.5"]) {
      const response = await get(`/api/matches/daily?limit=${limit}`);
      expect(response.status, `limit=${limit}`).toBe(400);
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("ranks two-way overlap above one-way above no-overlap with reasons", async () => {
    const response = await get("/api/matches/daily");
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.source).toBe("supabase");
    expect(typeof payload.generatedAt).toBe("string");

    const ids = payload.matches.map((m: { userId: string }) => m.userId);
    expect(ids).toEqual([candidateA, candidateB, candidateC]);

    const top = payload.matches[0];
    expect(top.isMutual).toBe(true);
    expect(top.matchedTags).toEqual(expect.arrayContaining(["farming", "business"]));
    expect(top.username).toBe("amina");
    expect(top.displayName).toBe("Amina");
    expect(top.avatarUrl).toBe("https://example.test/a.png");
    expect(top.breakdown.mutualUtility).toBe(1);
    expect(top.breakdown.proximity).toBe(1); // same cell
    expect(top.distanceMeters).toBe(0); // rounded to nearest 100
    expect(top.reasons.length).toBeGreaterThan(0);
    expect(top.reasons[0]).toContain("Two-way fit");

    const second = payload.matches[1];
    expect(second.isMutual).toBe(false);
    expect(second.breakdown.mutualUtility).toBeCloseTo(0.5, 10);
    expect(second.breakdown.proximity).toBe(0);
    expect(second.distanceMeters).toBeNull();
  });

  it("never serializes raw signals (comm vectors, H3 cells, histograms, trust)", async () => {
    const response = await get("/api/matches/daily");
    const text = JSON.stringify(await response.json());
    for (const leaked of ["comm_vector", "hourly_activity", "h3_res8", "h3_res6", "trust_score"]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("is deterministic — identical requests return identical rankings", async () => {
    const first = await (await get("/api/matches/daily")).json();
    const second = await (await get("/api/matches/daily")).json();
    expect(second.matches.map((m: { userId: string; score: number }) => [m.userId, m.score]))
      .toEqual(first.matches.map((m: { userId: string; score: number }) => [m.userId, m.score]));
  });

  it("respects the limit parameter", async () => {
    const payload = await (await get("/api/matches/daily?limit=1")).json();
    expect(payload.matches).toHaveLength(1);
    expect(payload.matches[0].userId).toBe(candidateA);
  });

  it("returns an empty list when the candidate pool is empty", async () => {
    state.rpc.mockResolvedValue([]);
    const payload = await (await get("/api/matches/daily")).json();
    expect(payload).toEqual({
      matches: [],
      source: "supabase",
      generatedAt: expect.any(String),
    });
    expect(state.get).not.toHaveBeenCalled(); // no rows fetch for an empty pool
  });

  it("fails closed with 503 when the candidate RPC fails", async () => {
    state.rpc.mockRejectedValue(new Error("boom"));
    expect((await get("/api/matches/daily")).status).toBe(503);
  });

  it("fails closed with 503 when the candidate RPC returns a malformed payload", async () => {
    state.rpc.mockResolvedValue(["not-a-uuid", 42]);
    expect((await get("/api/matches/daily")).status).toBe(503);
  });

  it("maps profile read failures to 502", async () => {
    state.getOne.mockRejectedValue(new (await import("../lib/supabase")).SupabaseError("boom", 500));
    expect((await get("/api/matches/daily")).status).toBe(502);
  });

  it("passes the caller's H3 rings and pool size to the candidate RPC", async () => {
    await get("/api/matches/daily");
    expect(state.rpc).toHaveBeenCalledWith("mutual_match_candidates_v2", {
      p_uid: me,
      p_offer_variants: expect.any(Array),
      p_need_variants: expect.any(Array),
      p_ring6: expect.arrayContaining([callerRow.h3_res6]),
      p_ring8: expect.arrayContaining([callerRow.h3_res8]),
      p_limit: 200,
    });
    const ring8 = state.rpc.mock.calls[0][1].p_ring8 as string[];
    expect(ring8).toHaveLength(7);
  });
});

describe("POST /matches/geo", () => {
  it("stores only H3 cells and echoes cells, never lat/lng", async () => {
    const response = await post("/api/matches/geo", { lat: -1.286389, lng: 36.817223 });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.cells.res8).toBe("887a6e42ddfffff");
    expect(payload.cells.res6).toMatch(/^[0-9a-f]{15}$/i);

    expect(state.updateMatchingIds).toHaveBeenCalledWith(
      "profiles",
      { id: me },
      { h3_res8: payload.cells.res8, h3_res6: payload.cells.res6 },
    );
    const changes = state.updateMatchingIds.mock.calls[0][2] as Record<string, unknown>;
    expect(Object.keys(changes).sort()).toEqual(["h3_res6", "h3_res8"]);
    expect(JSON.stringify(payload)).not.toContain("lat");
    expect(JSON.stringify(payload)).not.toContain("lng");
  });

  it("rejects malformed and out-of-range coordinates", async () => {
    for (const body of [
      { lat: "x", lng: 36.8 },
      { lat: 91, lng: 0 },
      { lat: 0, lng: 181 },
      { lat: Number.NaN, lng: 0 },
      {},
    ]) {
      const response = await post("/api/matches/geo", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await response.json()).code).toBe("INVALID_COORDINATES");
    }
    expect(state.updateMatchingIds).not.toHaveBeenCalled();
  });

  it("returns 409 PROFILE_REQUIRED when the profile row does not exist", async () => {
    state.updateMatchingIds.mockResolvedValue([]);
    const response = await post("/api/matches/geo", { lat: -1.28, lng: 36.81 });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PROFILE_REQUIRED");
  });

  it("maps storage failures to 502", async () => {
    state.updateMatchingIds.mockRejectedValue(
      new (await import("../lib/supabase")).SupabaseError("boom", 500),
    );
    expect((await post("/api/matches/geo", { lat: -1.28, lng: 36.81 })).status).toBe(502);
  });
});

describe("POST /matches/activity", () => {
  it("increments the caller's bucket for a valid hour", async () => {
    const response = await post("/api/matches/activity", { hour: 23 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, source: "supabase" });
    expect(state.rpc).toHaveBeenCalledWith("bump_hourly_activity", { p_uid: me, p_hour: 23 });
  });

  it("rejects hours outside 0..23 and non-integers", async () => {
    for (const hour of [-1, 24, 9.5, "9", null]) {
      const response = await post("/api/matches/activity", { hour });
      expect(response.status, String(hour)).toBe(400);
      expect((await response.json()).code).toBe("INVALID_HOUR");
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 409 PROFILE_REQUIRED when the RPC reports no profile row", async () => {
    state.rpc.mockResolvedValue(false);
    const response = await post("/api/matches/activity", { hour: 9 });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PROFILE_REQUIRED");
  });

  it("maps RPC failures to 502", async () => {
    state.rpc.mockRejectedValue(new (await import("../lib/supabase")).SupabaseError("boom", 500));
    expect((await post("/api/matches/activity", { hour: 9 })).status).toBe(502);
  });
});

describe("GET /matches/daily — handshake state", () => {
  it("attaches per-candidate handshake states to every ranked item", async () => {
    state.handshakes = [
      { user_low_id: me, user_high_id: candidateA, initiated_by: me, status: "pending" },
      { user_low_id: candidateB, user_high_id: me, initiated_by: candidateB, status: "pending" },
      { user_low_id: me, user_high_id: candidateC, initiated_by: candidateC, status: "confirmed" },
    ];
    const payload = await (await get("/api/matches/daily?limit=3")).json();
    expect(payload.matches).toHaveLength(3);
    const byUser = Object.fromEntries(
      payload.matches.map((m: { userId: string; handshake: string }) => [m.userId, m.handshake]),
    );
    expect(byUser[candidateA]).toBe("pending_mine");
    expect(byUser[candidateB]).toBe("pending_theirs");
    expect(byUser[candidateC]).toBe("confirmed");
    // The bidirectional pair filter must be visible on the read.
    const handshakeRead = state.get.mock.calls.find((call) => call[0] === "mutual_handshakes");
    expect(handshakeRead).toBeTruthy();
    expect(handshakeRead![1].filters.or).toContain(`user_low_id.eq.${me}`);
    expect(handshakeRead![1].filters.or).toContain(`user_high_id.eq.${me}`);
    // Regression: a missing "." before the "in.(...)" operator (e.g.
    // `user_high_idin.(...)`) is invalid PostgREST filter grammar and was
    // silently swallowed by the catch below in production, making every
    // handshake state read fail and every match show "none". Mocking the
    // Supabase client (as this suite does) never parses the wire string, so
    // only an exact-syntax assertion here catches that class of bug.
    expect(handshakeRead![1].filters.or).toMatch(/^\(and\(user_low_id\.eq\.[^,]+,user_high_id\.in\.\([^)]+\)\),and\(user_high_id\.eq\.[^,]+,user_low_id\.in\.\([^)]+\)\)\)$/);
    // Trust never serializes — handshake state only.
    expect(JSON.stringify(payload)).not.toContain("trust_score");
  });

  it("serves none for every item when no handshake rows exist", async () => {
    const payload = await (await get("/api/matches/daily")).json();
    expect(payload.matches.length).toBeGreaterThan(0);
    expect(payload.matches.every((m: { handshake: string }) => m.handshake === "none")).toBe(true);
  });

  it("degrades to none on a handshake read failure instead of failing the ranking", async () => {
    state.get.mockImplementation(async (table: string) => {
      if (table === "profiles") return candidateRows;
      if (table === "personality_results") return candidatePersonalities;
      if (table === "mutual_handshakes") {
        throw new (await import("../lib/supabase")).SupabaseError("boom", 500);
      }
      return [];
    });
    const response = await get("/api/matches/daily");
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.matches.length).toBeGreaterThan(0);
    expect(payload.matches.every((m: { handshake: string }) => m.handshake === "none")).toBe(true);
  });
});

describe("POST /matches/handshake", () => {
  it("rejects invalid bodies and self-handshakes with 400", async () => {
    for (const body of [{ userId: 123 }, {}, { userId: "not-a-uuid" }, { userId: me }, { userId: me.toUpperCase(), extra: 1 }]) {
      const response = await post("/api/matches/handshake", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await response.json()).code).toBe("INVALID_HANDSHAKE");
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 401 without an auth subject", async () => {
    const response = await post("/api/matches/handshake", { userId: candidateA }, { "x-test-supabase-subject": "" });
    expect(response.status).toBe(401);
  });

  it("returns 503 when Supabase is unconfigured", async () => {
    state.configured = false;
    const response = await post("/api/matches/handshake", { userId: candidateA });
    expect(response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 409 when the caller has no profile row", async () => {
    state.getOne.mockImplementation(async (_table: string, options: { filters?: Record<string, string> }) => {
      if (options.filters?.id === `eq.${me}`) return null;
      return { id: candidateA };
    });
    const response = await post("/api/matches/handshake", { userId: candidateA });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PROFILE_REQUIRED");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the counterparty has no profile row", async () => {
    state.getOne.mockImplementation(async (_table: string, options: { filters?: Record<string, string> }) => {
      if (options.filters?.id === `eq.${candidateA}`) return null;
      return callerRow;
    });
    const response = await post("/api/matches/handshake", { userId: candidateA });
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("MATCH_NOT_FOUND");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns 403 HANDSHAKE_BLOCKED when either side blocks the other", async () => {
    state.rpc.mockResolvedValue("blocked");
    const response = await post("/api/matches/handshake", { userId: candidateA });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Handshake unavailable for this account",
      code: "HANDSHAKE_BLOCKED",
    });
  });

  it("maps initiated and already_pending to status:initiated", async () => {
    for (const outcome of ["initiated", "already_pending"]) {
      state.rpc.mockResolvedValue(outcome);
      const response = await post("/api/matches/handshake", { userId: candidateA });
      expect(response.status, outcome).toBe(200);
      expect(await response.json()).toEqual({ status: "initiated", source: "supabase" });
    }
    expect(state.rpc).toHaveBeenCalledWith("mutual_handshake_v1", {
      p_caller: me,
      p_other: candidateA,
    });
  });

  it("returns confirmed / already_confirmed without any trust value", async () => {
    for (const outcome of ["confirmed", "already_confirmed"]) {
      state.rpc.mockResolvedValue(outcome);
      const response = await post("/api/matches/handshake", { userId: candidateA });
      expect(response.status, outcome).toBe(200);
      const payload = await response.json();
      expect(payload.status).toBe(outcome);
      expect(JSON.stringify(payload)).not.toContain("trust");
    }
  });

  it("502s on an unknown RPC outcome", async () => {
    state.rpc.mockResolvedValue("sideways");
    const response = await post("/api/matches/handshake", { userId: candidateA });
    expect(response.status).toBe(502);
    expect((await response.json()).error).toBe("Handshake could not be recorded");
  });

  it("maps Supabase failures to 502", async () => {
    state.rpc.mockRejectedValue(new (await import("../lib/supabase")).SupabaseError("boom", 500));
    expect((await post("/api/matches/handshake", { userId: candidateA })).status).toBe(502);
  });
});

describe("optional match signals", () => {
  it("still ranks when the personality table cannot be read", async () => {
    state.getOne.mockImplementation(async (table: string) => {
      if (table === "profiles") return callerRow;
      throw new Error("relation does not exist");
    });
    state.get.mockImplementation(async (table: string) => {
      if (table === "profiles") return candidateRows;
      if (table === "mutual_handshakes") return [];
      throw new Error("relation does not exist");
    });
    const response = await get("/api/matches/daily");
    expect(response.status).toBe(200);
    expect((await response.json()).matches.length).toBeGreaterThan(0);
  });
});
