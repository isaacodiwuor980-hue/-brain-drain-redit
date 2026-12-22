import { beforeEach, describe, expect, it, vi } from "vitest";

const { clearOwnedLocalData } = vi.hoisted(() => ({
  clearOwnedLocalData: vi.fn(),
}));

vi.mock("./db", () => ({
  idb: { clearOwnedLocalData },
}));

import { refreshLocalData } from "./data-maintenance";

describe("refreshLocalData", () => {
  beforeEach(() => vi.clearAllMocks());

  it("clears only data owned by the active account", async () => {
    const removed = { brains: 2, posts: 1 };
    clearOwnedLocalData.mockResolvedValue(removed);

    await expect(refreshLocalData("account-123")).resolves.toEqual(removed);
    expect(clearOwnedLocalData).toHaveBeenCalledTimes(1);
    expect(clearOwnedLocalData).toHaveBeenCalledWith("account-123");
  });

  it("refuses to run without an account owner", async () => {
    await expect(refreshLocalData("   ")).rejects.toThrow("An active account owner is required.");
    expect(clearOwnedLocalData).not.toHaveBeenCalled();
  });
});
