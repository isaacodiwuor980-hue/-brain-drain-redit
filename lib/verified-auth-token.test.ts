import { afterEach, describe, expect, it, vi } from "vitest";

const getAuthSession = vi.hoisted(() => vi.fn());
vi.mock("./auth-token", () => ({ getAuthSession }));

import { getVerifiedAuthToken } from "./verified-auth-token";

afterEach(() => vi.clearAllMocks());

describe("account-bound Firebase bearer tokens", () => {
  it("returns a token only for the expected signed-in UID", async () => {
    getAuthSession.mockResolvedValue({ uid: "firebase-user-a", token: "token-a" });
    await expect(getVerifiedAuthToken("firebase-user-a")).resolves.toBe("token-a");
  });

  it("rejects a token captured after an account switch", async () => {
    getAuthSession.mockResolvedValue({ uid: "firebase-user-b", token: "token-b" });
    await expect(getVerifiedAuthToken("firebase-user-a")).rejects.toThrow("Your sign-in changed");
  });

  it("rejects signed-out or expired-token sessions", async () => {
    getAuthSession.mockResolvedValueOnce(null);
    await expect(getVerifiedAuthToken("firebase-user-a")).rejects.toThrow("Your sign-in changed");
    getAuthSession.mockResolvedValueOnce({ uid: "firebase-user-a", token: null });
    await expect(getVerifiedAuthToken("firebase-user-a")).rejects.toThrow("Your sign-in changed");
  });

  it("does not fetch a token without an expected account", async () => {
    await expect(getVerifiedAuthToken(null)).rejects.toThrow("Authentication required");
    expect(getAuthSession).not.toHaveBeenCalled();
  });
});
