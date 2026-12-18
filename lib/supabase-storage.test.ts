import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  getAuthSession: vi.fn(),
}));
vi.mock("./api-client", () => ({ api: { request: mocks.request } }));
vi.mock("./auth-token", () => ({ getAuthSession: mocks.getAuthSession }));

import { PROFILE_IMAGE_MAX_BYTES, uploadProfileImage } from "./supabase-storage";

const png = new File([
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]),
], "avatar.png", { type: "image/png" });
const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const session = (uid: string, token: string) => ({ uid, token });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthSession.mockResolvedValue(session(alice, "supabase-access-token"));
  mocks.request.mockResolvedValue({
    kind: "avatar",
    url: "https://staging.example.supabase.co/storage/v1/object/public/profile-media/supabase-uuid/profile/avatar",
  });
});
afterEach(() => vi.restoreAllMocks());

describe("Supabase profile image client", () => {
  it("sends bytes with the active Supabase bearer token and no caller-selected owner ID", async () => {
    const url = await uploadProfileImage("avatar", png);
    expect(url).toContain("/profile-media/supabase-uuid/profile/avatar");
    expect(mocks.request).toHaveBeenCalledWith("/api/me/profile-image/avatar", expect.objectContaining({
      method: "POST",
      headers: {
        Authorization: "Bearer supabase-access-token",
        "Content-Type": "image/png",
      },
      body: png,
      timeoutMs: 20_000,
    }));
    expect(mocks.getAuthSession).toHaveBeenCalledTimes(2);
  });

  it("rejects guest sessions before network access", async () => {
    mocks.getAuthSession.mockResolvedValue(session("guest-local", "guest-token"));
    await expect(uploadProfileImage("avatar", png)).rejects.toThrow(/permanent account/i);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects invalid image signatures and unsupported formats before network access", async () => {
    const spoofed = new File(["not png"], "spoof.png", { type: "image/png" });
    await expect(uploadProfileImage("avatar", spoofed)).rejects.toThrow(/does not match/i);
    const svg = new File(["<svg/>"], "avatar.svg", { type: "image/svg+xml" });
    await expect(uploadProfileImage("cover", svg)).rejects.toThrow(/JPEG, PNG or WebP/i);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects empty and oversized uploads", async () => {
    await expect(uploadProfileImage("avatar", new File([], "empty.png", { type: "image/png" }))).rejects.toThrow(/no larger than 2 MB/i);
    await expect(uploadProfileImage("cover", new File([new Uint8Array(PROFILE_IMAGE_MAX_BYTES + 1)], "large.png", { type: "image/png" }))).rejects.toThrow(/no larger than 2 MB/i);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects account switches before accepting the uploaded URL", async () => {
    mocks.getAuthSession.mockResolvedValueOnce(session(alice, "supabase-access-token")).mockResolvedValueOnce(session(bob, "another-token"));
    await expect(uploadProfileImage("avatar", png)).rejects.toThrow(/account changed/i);
  });

  it("does not accept a malformed server URL or response kind", async () => {
    mocks.request.mockResolvedValueOnce({ kind: "cover", url: "https://evil.example/image.png" });
    await expect(uploadProfileImage("avatar", png)).rejects.toThrow(/could not be confirmed/i);
    mocks.request.mockResolvedValueOnce({ kind: "avatar", url: "javascript:alert(1)" });
    await expect(uploadProfileImage("avatar", png)).rejects.toThrow(/could not be confirmed/i);
  });
});
