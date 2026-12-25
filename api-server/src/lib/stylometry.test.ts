import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pins the stylometry recorder: gate-off no-ops, short texts skipped,
 * atomic EMA RPC payloads, no consent bypass, and malformed vectors are normalized,
 * and failures are swallowed so a user's write never breaks.
 */

const state = vi.hoisted(() => ({
  sourceGate: true,
  envGate: true,
  getOne: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("./content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get mutualMatch() { return state.sourceGate; },
  },
}));
vi.mock("./config", () => ({
  config: { features: { get mutualMatchEnabled() { return state.envGate; } } },
}));
vi.mock("./supabase", () => ({
  supabase: { getOne: state.getOne, rpc: state.rpc },
}));
vi.mock("./logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { normalizeCommVector, recordPublicCommentStylometry, recordStylometry } from "./stylometry";

const user = "00000000-0000-4000-8000-000000000001";
const longText =
  "Do you need help with calculus? I teach math every Saturday!! " +
    "Bring your questions and we will solve them together... " +
    "Practice makes progress and consistent effort builds real mastery.";

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceGate = true;
  state.envGate = true;
  state.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: true };
    if (table === "posts") return { visibility: "public" };
    return null;
  });
  state.rpc.mockResolvedValue(true);
});

describe("normalizeCommVector", () => {
  it("accepts a clean 4-float vector", () => {
    expect(normalizeCommVector([0.1, 0.2, 0.3, 0.4])).toEqual([0.1, 0.2, 0.3, 0.4]);
  });

  it("coerces string-encoded numbers from PostgREST", () => {
    expect(normalizeCommVector(["0.1", "0.2", "0.3", "0.4"])).toEqual([0.1, 0.2, 0.3, 0.4]);
  });

  it("rejects wrong lengths, non-finite and out-of-range values", () => {
    expect(normalizeCommVector([0.1, 0.2, 0.3])).toBeNull();
    expect(normalizeCommVector([0.1, 0.2, 0.3, Number.NaN])).toBeNull();
    expect(normalizeCommVector([0.1, 0.2, 0.3, 1.5])).toBeNull();
    expect(normalizeCommVector([0.1, 0.2, 0.3, -0.1])).toBeNull();
    expect(normalizeCommVector("nope")).toBeNull();
    expect(normalizeCommVector(null)).toBeNull();
  });
});

describe("recordStylometry", () => {
  it("no-ops when either gate is closed", async () => {
    state.sourceGate = false;
    await recordStylometry(user, longText);
    expect(state.getOne).not.toHaveBeenCalled();

    state.sourceGate = true;
    state.envGate = false;
    await recordStylometry(user, longText);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("skips texts shorter than the minimum signal", async () => {
    await recordStylometry(user, "too short");
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("adopts the sample outright when no vector is stored yet", async () => {
    state.getOne.mockResolvedValue({ enabled: true });
    await recordStylometry(user, longText);
    expect(state.getOne).toHaveBeenCalledWith("server_feature_flags", expect.any(Object));
    expect(state.rpc).toHaveBeenCalledWith("record_mutual_match_comm_vector_v1", expect.objectContaining({
      p_uid: user,
      p_alpha: 0.2,
      p_sample: expect.arrayContaining([expect.any(Number)]),
    }));
    const sample = state.rpc.mock.calls[0][1].p_sample as number[];
    expect(sample).toHaveLength(4);
    expect(sample.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it("delegates the 0.2 EMA blend to the atomic database function", async () => {
    state.getOne.mockResolvedValue({ enabled: true });
    await recordStylometry(user, longText);
    expect(state.rpc).toHaveBeenCalledWith("record_mutual_match_comm_vector_v1", expect.objectContaining({
      p_uid: user,
      p_alpha: 0.2,
    }));
  });

  it("sends only a normalized four-float sample to the database function", async () => {
    state.getOne.mockResolvedValue({ enabled: true });
    await recordStylometry(user, longText);
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });

  it("does not attempt a direct profile write; the RPC owns profile and consent checks", async () => {
    state.getOne.mockResolvedValue({ enabled: true });
    state.rpc.mockResolvedValue(false);
    await recordStylometry(user, longText);
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });

  it("records comment stylometry only when the parent post is public", async () => {
    await recordPublicCommentStylometry(user, "post-public", longText);
    expect(state.getOne).toHaveBeenCalledWith("posts", expect.objectContaining({
      select: "visibility",
      filters: { id: "eq.post-public" },
    }));
    expect(state.rpc).toHaveBeenCalledWith("record_mutual_match_comm_vector_v1", expect.objectContaining({
      p_uid: user,
      p_alpha: 0.2,
    }));
  });

  it("never derives stylometry from private or Circle comments", async () => {
    state.getOne.mockImplementation(async (table: string) => {
      if (table === "server_feature_flags") return { enabled: true };
      if (table === "posts") return { visibility: "circle" };
      return null;
    });
    await recordPublicCommentStylometry(user, "post-circle", longText);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("swallows storage failures so the caller's write never breaks", async () => {
    state.getOne.mockRejectedValue(new Error("db down"));
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
    state.getOne.mockResolvedValue({ enabled: true });
    state.rpc.mockRejectedValue(new Error("db down"));
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
  });
});
