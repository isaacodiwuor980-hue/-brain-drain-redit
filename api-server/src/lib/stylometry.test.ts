import { beforeEach, describe, expect, it, vi } from "vitest";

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
    if (table === "posts") return { visibility: "public", community_id: null };
    return null;
  });
  state.rpc.mockResolvedValue(true);
});

describe("normalizeCommVector", () => {
  it("accepts a clean four-float vector", () => {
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
  it("no-ops when either source or environment gate is closed", async () => {
    state.sourceGate = false;
    await recordStylometry(user, longText);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();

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

  it("requires the database release flag before writing", async () => {
    state.getOne.mockResolvedValue({ enabled: false });
    await recordStylometry(user, longText);
    expect(state.getOne).toHaveBeenCalledWith("server_feature_flags", expect.objectContaining({
      filters: { name: "eq.mutual_match_v1", enabled: "eq.true" },
    }));
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("sends a normalized four-float sample to the atomic consent-checked RPC", async () => {
    await recordStylometry(user, longText);
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("record_mutual_match_comm_vector_v1", expect.objectContaining({
      p_uid: user,
      p_alpha: 0.2,
      p_sample: expect.arrayContaining([expect.any(Number)]),
    }));
    const sample = state.rpc.mock.calls[0][1].p_sample as number[];
    expect(sample).toHaveLength(4);
    expect(sample.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)).toBe(true);
    expect(state.getOne).not.toHaveBeenCalledWith("profiles", expect.anything());
  });

  it("does not write directly to profiles and accepts a consent-denied RPC result", async () => {
    state.rpc.mockResolvedValue(false);
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
    expect(state.rpc).toHaveBeenCalledWith("record_mutual_match_comm_vector_v1", expect.any(Object));
  });

  it("records comment stylometry only for public non-Circle parent posts", async () => {
    await recordPublicCommentStylometry(user, "post-public", longText);
    expect(state.getOne).toHaveBeenCalledWith("posts", expect.objectContaining({
      select: "visibility,community_id",
      filters: { id: "eq.post-public" },
    }));
    expect(state.rpc).toHaveBeenCalledWith("record_mutual_match_comm_vector_v1", expect.objectContaining({
      p_uid: user,
      p_alpha: 0.2,
    }));
  });

  it("excludes private posts and public Circle posts from comment stylometry", async () => {
    state.getOne.mockImplementation(async (table: string) => {
      if (table === "server_feature_flags") return { enabled: true };
      if (table === "posts") return { visibility: "private", community_id: null };
      return null;
    });
    await recordPublicCommentStylometry(user, "post-private", longText);
    expect(state.rpc).not.toHaveBeenCalled();

    state.getOne.mockImplementation(async (table: string) => {
      if (table === "server_feature_flags") return { enabled: true };
      if (table === "posts") return { visibility: "public", community_id: "circle-1" };
      return null;
    });
    await recordPublicCommentStylometry(user, "post-circle", longText);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("swallows storage failures so a user's write never breaks", async () => {
    state.getOne.mockRejectedValue(new Error("db down"));
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
    state.getOne.mockResolvedValue({ enabled: true });
    state.rpc.mockRejectedValue(new Error("db down"));
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
  });
});
