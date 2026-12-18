import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-client";
import { shouldReconcileWeightedVoteError } from "./use-weighted-post-vote";

describe("weighted vote uncertain-write recovery", () => {
  it("reconciles network, timeout, conflict, rate-limit and server failures", () => {
    for (const status of [0, 408, 409, 429, 500, 502, 503]) {
      expect(shouldReconcileWeightedVoteError(new ApiError("request failed", status))).toBe(true);
    }
  });

  it("does not refetch after deterministic authentication or validation rejection", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(shouldReconcileWeightedVoteError(new ApiError("request rejected", status))).toBe(false);
    }
  });

  it("treats non-HTTP network errors as uncertain", () => {
    expect(shouldReconcileWeightedVoteError(new TypeError("Failed to fetch"))).toBe(true);
    expect(shouldReconcileWeightedVoteError(new Error("Request timed out"))).toBe(true);
  });
});
