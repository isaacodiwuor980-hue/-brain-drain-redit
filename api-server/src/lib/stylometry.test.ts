import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pins the stylometry recorder: gate-off no-ops, short texts skipped,
 * EMA blend on stored vectors, malformed stored vectors adopt the sample,
 * and failures are swallowed so a user's write never breaks.
 */

const state = vi.hoisted(() => ({
  sourceGate: true,
  envGate: true,
  getOne: vi.fn(),
  update: vi.fn(),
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
  supabase: { getOne: state.getOne, update: state.update },
}));
vi.mock("./logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { normalizeCommVector, recordStylometry } from "./stylometry";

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
    if (table === "profiles") return { comm_vector: null, mutual_match_opt_in: true };
    return null;
  });
  state.update.mockResolvedValue(undefined);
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
    expect(state.update).not.toHaveBeenCalled();
  });

  it("skips texts shorter than the minimum signal", async () => {
    await recordStylometry(user, "too short");
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.update).not.toHaveBeenCalled();
  });

  it("no-ops when the server flag or user opt-in consent is off", async () => {
    state.getOne.mockImplementation(async (table: string) =>
      table === "server_feature_flags" ? { enabled: false } : { comm_vector: null, mutual_match_opt_in: true });
    await recordStylometry(user, longText);
    expect(state.update).not.toHaveBeenCalled();

    state.getOne.mockImplementation(async (table: string) =>
      table === "server_feature_flags" ? { enabled: true } : { comm_vector: null, mutual_match_opt_in: false });
    await recordStylometry(user, longText);
    expect(state.update).not.toHaveBeenCalled();
  });

  it("adopts the sample outright when no vector is stored yet", async () => {
    await recordStylometry(user, longText);
    expect(state.getOne).toHaveBeenCalledWith(
      "profiles",
      expect.objectContaining({ filters: { id: `eq.${user}` } }),
    );
    expect(state.update).toHaveBeenCalledTimes(1);
    const [, , changes] = state.update.mock.calls[0];
    const vector = (changes as { comm_vector: number[] }).comm_vector;
    expect(vector).toHaveLength(4);
    expect(vector.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it("blends with alpha 0.2 toward the incoming sample", async () => {
    state.getOne.mockImplementation(async (table: string) =>
      table === "server_feature_flags" ? { enabled: true } : { comm_vector: [1, 1, 1, 1], mutual_match_opt_in: true });
    await recordStylometry(user, longText);
    const [, , changes] = state.update.mock.calls[0];
    const vector = (changes as { comm_vector: number[] }).comm_vector;
    // Every bucket moves 20 % toward the sample: 0.8·1 + 0.2·sample ∈ [0.8, 1].
    for (const value of vector) {
      expect(value).toBeGreaterThanOrEqual(0.8);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it("treats a malformed stored vector as absent (adopt the sample)", async () => {
    state.getOne.mockImplementation(async (table: string) =>
      table === "server_feature_flags"
        ? { enabled: true }
        : { comm_vector: ["bad", 2, null, Number.NaN], mutual_match_opt_in: true });
    await recordStylometry(user, longText);
    expect(state.update).toHaveBeenCalledTimes(1);
  });

  it("no-ops when the profile row is missing", async () => {
    state.getOne.mockImplementation(async (table: string) =>
      table === "server_feature_flags" ? { enabled: true } : null);
    await recordStylometry(user, longText);
    expect(state.update).not.toHaveBeenCalled();
  });

  it("swallows storage failures so the caller's write never breaks", async () => {
    state.getOne.mockRejectedValue(new Error("db down"));
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
    state.update.mockRejectedValue(new Error("db down"));
    await expect(recordStylometry(user, longText)).resolves.toBeUndefined();
  });
});
