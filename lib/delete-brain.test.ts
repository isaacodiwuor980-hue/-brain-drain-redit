import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ local: vi.fn() }));
vi.mock("./db", () => ({ idb: { deleteBrainWithNodes: mock.local } }));
import { deleteBrainData } from "./delete-brain";

beforeEach(() => { vi.clearAllMocks(); mock.local.mockResolvedValue(undefined); });

describe("owner-checked local Brain deletion", () => {
  it("deletes local data only for a supplied owner and does not touch cloud APIs", async () => {
    expect(await deleteBrainData("b1", "local-user-a")).toEqual({ cloud: "paused" });
    expect(mock.local).toHaveBeenCalledWith("b1", "local-user-a");
  });

  it("rejects a missing owner without calling storage", async () => {
    await expect(deleteBrainData("b1", "")).rejects.toThrow(/sign in or continue as a guest/i);
    expect(mock.local).not.toHaveBeenCalled();
  });

  it("rejects if owner-checked local deletion fails", async () => {
    mock.local.mockRejectedValueOnce(new Error("not owner"));
    await expect(deleteBrainData("b1", "local-user-b")).rejects.toThrow("not owner");
    expect(mock.local).toHaveBeenCalledWith("b1", "local-user-b");
  });
});
