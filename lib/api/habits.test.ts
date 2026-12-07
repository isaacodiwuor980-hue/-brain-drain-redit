import { afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn() }));
vi.mock("../api-client", () => ({
  api: mock,
  ApiError: class MockApiError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
import { ApiError } from "../api-client";
import { deletePrivateHabit, isSharedHabitsFeatureDisabled, listMySharedHabits, savePrivateHabit } from "./habits";
afterEach(() => vi.clearAllMocks());
const habit = {
  id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast", timing: "after" as const,
  reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
  status: "private" as const, createdAt: 1796450400000,
};

describe("private habits API", () => {
  it("recognizes only an explicit feature-off response", () => {
    expect(isSharedHabitsFeatureDisabled(new ApiError("off", 404, { code: "FEATURE_DISABLED" }))).toBe(true);
    expect(isSharedHabitsFeatureDisabled(new ApiError("other", 404, { code: "HABIT_NOT_FOUND" }))).toBe(false);
    expect(isSharedHabitsFeatureDisabled(new ApiError("down", 503, {}))).toBe(false);
  });
  it("lists the current owner's cloud habits with no cache", async () => {
    mock.get.mockResolvedValue({ habits: [habit], source: "supabase" });
    await expect(listMySharedHabits("firebase-token")).resolves.toEqual([habit]);
    expect(mock.get).toHaveBeenCalledWith("/api/v1/habits/mine", expect.objectContaining({
      cache: "no-store", headers: { Authorization: "Bearer firebase-token" },
    }));
  });
  it("writes private fields but not ownership or moderation claims", async () => {
    mock.request.mockResolvedValue({ habit, source: "supabase" });
    await expect(savePrivateHabit(habit, "firebase-token")).resolves.toEqual(habit);
    expect(mock.request).toHaveBeenCalledWith("/api/v1/habits", expect.objectContaining({
      method: "PUT",
      json: expect.objectContaining({ id: "habit-1", newRoutine: "Read", targetStreak: 7 }),
    }));
    const requestBody = mock.request.mock.calls[0][1].json as Record<string, unknown>;
    expect(requestBody).not.toHaveProperty("authorId");
    expect(requestBody).not.toHaveProperty("reviewerId");
    expect(requestBody).not.toHaveProperty("status");
  });
  it("deletes with the authenticated owner session", async () => {
    mock.request.mockResolvedValue(undefined);
    await expect(deletePrivateHabit("habit-1", "firebase-token")).resolves.toBeUndefined();
    expect(mock.request).toHaveBeenCalledWith("/api/v1/habits/habit-1", expect.objectContaining({
      method: "DELETE", headers: { Authorization: "Bearer firebase-token" },
    }));
  });
});
