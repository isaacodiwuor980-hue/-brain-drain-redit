import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ clearOwnedLocalData: vi.fn(), clearAll: vi.fn(), storeNames: vi.fn() }));
vi.mock("./db", () => ({ idb: mocks }));
import { refreshLocalData } from "./data-maintenance";

/**
 * F6: "Refresh local data" must be owner-scoped. It used to clear 18 object
 * stores device-wide, wiping every account's data on a shared browser.
 */
describe("refreshLocalData (F6)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("clears only the active account's owned records", async () => {
    mocks.clearOwnedLocalData.mockResolvedValueOnce({ brains: 2, posts: 1 });
    const removed = await refreshLocalData("owner-a");
    expect(mocks.clearOwnedLocalData).toHaveBeenCalledWith("owner-a");
    expect(mocks.clearOwnedLocalData).toHaveBeenCalledTimes(1);
    expect(removed).toEqual({ brains: 2, posts: 1 });
  });

  it("never performs a device-wide clear", async () => {
    mocks.clearOwnedLocalData.mockResolvedValueOnce({});
    await refreshLocalData("owner-a");
    expect(mocks.clearAll).not.toHaveBeenCalled();
    expect(mocks.storeNames).not.toHaveBeenCalled();
  });

  it("refuses to run without an active account", async () => {
    await expect(refreshLocalData("")).rejects.toThrow(/active account owner is required/i);
    expect(mocks.clearOwnedLocalData).not.toHaveBeenCalled();
    expect(mocks.clearAll).not.toHaveBeenCalled();
  });

  it("propagates a storage failure instead of reporting success", async () => {
    mocks.clearOwnedLocalData.mockRejectedValueOnce(new Error("blocked"));
    await expect(refreshLocalData("owner-a")).rejects.toThrow("blocked");
  });
});
