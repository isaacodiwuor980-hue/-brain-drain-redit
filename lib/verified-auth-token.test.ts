import { afterEach, describe, expect, it, vi } from "vitest";
const getAuthSession = vi.hoisted(() => vi.fn());
vi.mock("./auth-token", () => ({ getAuthSession }));
import { getVerifiedAuthToken } from "./verified-auth-token";
afterEach(() => vi.clearAllMocks());
describe("account-bound Supabase bearer tokens", () => {
  it("returns a token only for the expected signed-in UUID", async () => {
    getAuthSession.mockResolvedValue({ uid: "00000000-0000-4000-8000-000000000001", token: "token-a" });
    await expect(getVerifiedAuthToken("00000000-0000-4000-8000-000000000001")).resolves.toBe("token-a");
  });
  it("rejects a token captured after an account switch", async () => {
    getAuthSession.mockResolvedValue({ uid: "00000000-0000-4000-8000-000000000002", token: "token-b" });
    await expect(getVerifiedAuthToken("00000000-0000-4000-8000-000000000001")).rejects.toThrow("Your sign-in changed");
  });
  it("rejects signed-out or missing-token sessions", async () => {
    getAuthSession.mockResolvedValueOnce(null);
    await expect(getVerifiedAuthToken("00000000-0000-4000-8000-000000000001")).rejects.toThrow("Your sign-in changed");
    getAuthSession.mockResolvedValueOnce({ uid: "00000000-0000-4000-8000-000000000001", token: null });
    await expect(getVerifiedAuthToken("00000000-0000-4000-8000-000000000001")).rejects.toThrow("Your sign-in changed");
  });
  it("does not fetch a token without an expected account", async () => {
    await expect(getVerifiedAuthToken(null)).rejects.toThrow("Authentication required");
    expect(getAuthSession).not.toHaveBeenCalled();
  });
});
