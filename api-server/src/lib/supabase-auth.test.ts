import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./config", () => ({
  config: { supabase: { url: "https://example.supabase.co", serviceRoleKey: "server-only-key", timeoutMs: 2500 } },
}));

import { extractBearerToken, verifySupabaseToken, SupabaseAuthUpstreamError } from "./supabase-auth";

const uuid = "7f3a1c2d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
function token(authTime = 1_765_000_000) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256" })}.${encode({ sub: uuid, auth_time: authTime })}.signature`;
}

afterEach(() => vi.unstubAllGlobals());

describe("Supabase Auth verification", () => {
  it("validates the bearer token with Supabase Auth and maps the canonical UUID", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      id: uuid,
      email: "member@example.test",
      email_confirmed_at: "2026-12-04T08:00:00.000Z",
      user_metadata: { display_name: "Member", avatar_url: "https://example.test/avatar.png" },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await verifySupabaseToken(token());
    expect(result).toMatchObject({
      uid: uuid,
      email: "member@example.test",
      emailVerified: true,
      displayName: "Member",
      photoURL: "https://example.test/avatar.png",
      authTime: 1_765_000_000,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.supabase.co/auth/v1/user",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          apikey: "server-only-key",
          Authorization: `Bearer ${token()}`,
        }),
      }),
    );
  });

  it("rejects expired, invalid or revoked access tokens", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 401 })));
    await expect(verifySupabaseToken(token())).rejects.toThrow("Invalid or expired");
  });

  it("classifies Auth service outages separately from invalid credentials", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("network detail")));
    await expect(verifySupabaseToken(token())).rejects.toBeInstanceOf(SupabaseAuthUpstreamError);
  });

  it("extracts only a well-formed bearer token", () => {
    expect(extractBearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
  });
});
