import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  request: vi.fn(),
}));

const envMock = vi.hoisted(() => ({
  apiEnabled: true,
}));

vi.mock("../api-client", () => ({ api: apiMock }));
vi.mock("../env", () => ({ env: envMock }));

import { blockAccount, listBlockedAccounts, unblockAccount } from "./blocks";

describe("blocks client adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envMock.apiEnabled = true;
  });

  it("fails closed offline and forwards authenticated block calls when API is enabled", async () => {
    envMock.apiEnabled = false;
    await expect(listBlockedAccounts()).resolves.toEqual([]);
    await expect(blockAccount("00000000-0000-4000-8000-00000000000b")).rejects.toThrow(/offline/i);
    await expect(unblockAccount("00000000-0000-4000-8000-00000000000b")).rejects.toThrow(/offline/i);
    expect(apiMock.get).not.toHaveBeenCalled();

    envMock.apiEnabled = true;
    apiMock.get.mockResolvedValueOnce({ blocks: [{ userId: "u2", avatarUrl: null, blockedAt: "2026-12-18T00:00:00Z" }] });
    await expect(listBlockedAccounts()).resolves.toHaveLength(1);

    apiMock.post.mockResolvedValueOnce({ userId: "u2", isBlocked: true, blockedAt: "2026-12-18T00:00:00Z" });
    await expect(blockAccount("u2")).resolves.toMatchObject({ userId: "u2", isBlocked: true });

    apiMock.request.mockResolvedValueOnce({ userId: "u2", isBlocked: false, blockedAt: null });
    await expect(unblockAccount("u2")).resolves.toMatchObject({ userId: "u2", isBlocked: false });
    expect(apiMock.request).toHaveBeenCalledWith("/api/me/blocks/u2", { method: "DELETE" });
  });
});
