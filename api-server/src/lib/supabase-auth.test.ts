import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./config", () => ({ config: { supabase: { url: "https://project.supabase.co", publishableKey: "sb_publishable_test" } } }));
import { verifySupabaseToken, SupabaseAuthInvalidTokenError, SupabaseAuthUpstreamError } from "./supabase-auth";
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const uid = "00000000-0000-4000-8000-000000000001";
const token = (claims: Record<string, unknown>) => `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "https://project.supabase.co/auth/v1", aud: "authenticated", role: "authenticated", ...claims })}.synthetic-signature`;
afterEach(() => vi.unstubAllGlobals());
describe("Supabase Auth access-token verification", () => {
  it("uses the Auth user endpoint as authority and resolves the canonical UUID", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: uid, email: "person@example.test", email_confirmed_at: "2026-12-07T10:00:00.000Z", user_metadata: { display_name: "Person", avatar_url: "https://cdn.example/avatar.png" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await verifySupabaseToken(token({ sub: uid, amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - 30 }] }));
    expect(result).toMatchObject({ uid, email: "person@example.test", emailVerified: true, displayName: "Person", photoURL: "https://cdn.example/avatar.png" });
    expect(result.authTime).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledWith("https://project.supabase.co/auth/v1/user", expect.objectContaining({ headers: expect.objectContaining({ apikey: "sb_publishable_test", Authorization: expect.stringContaining("Bearer ") }) }));
  });
  it("rejects a token subject that differs from the canonical Auth user ID", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000002" }), { status: 200 })));
    await expect(verifySupabaseToken(token({ sub: uid }))).rejects.toBeInstanceOf(SupabaseAuthInvalidTokenError);
  });
  it("rejects malformed UUID identities even when Auth returns success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "not-a-uuid" }), { status: 200 })));
    await expect(verifySupabaseToken(token({ sub: "not-a-uuid" }))).rejects.toBeInstanceOf(SupabaseAuthInvalidTokenError);
  });
  it("rejects anon, service-role, wrong-audience and wrong-project tokens", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ id: uid }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    for (const claims of [
      { sub: uid, role: "anon" },
      { sub: uid, role: "service_role" },
      { sub: uid, aud: "anon" },
      { sub: uid, iss: "https://another-project.supabase.co/auth/v1" },
    ]) {
      await expect(verifySupabaseToken(token(claims))).rejects.toBeInstanceOf(SupabaseAuthInvalidTokenError);
    }
  });

  it("keeps the upstream timeout active until the response body is consumed", async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    const json = vi.fn(async () => {
      expect(clearTimeoutSpy).not.toHaveBeenCalled();
      return { id: uid };
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json,
    }));
    try {
      await verifySupabaseToken(token({ sub: uid }));
      expect(json).toHaveBeenCalledOnce();
      expect(clearTimeoutSpy).toHaveBeenCalledOnce();
    } finally {
      clearTimeoutSpy.mockRestore();
    }
  });
  it("rejects credentials when Auth returns 401 or 403", async () => {
    for (const status of [401, 403]) {
      const cancel = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        status,
        ok: false,
        body: { cancel },
      }));
      await expect(verifySupabaseToken(token({ sub: uid }))).rejects.toBeInstanceOf(SupabaseAuthInvalidTokenError);
      expect(cancel).toHaveBeenCalledOnce();
    }
  });
  it("separates provider outages from invalid credentials", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("private network detail")));
    await expect(verifySupabaseToken(token({ sub: uid }))).rejects.toBeInstanceOf(SupabaseAuthUpstreamError);
  });
  it("fails closed when Auth returns a server error", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      status: 503,
      ok: false,
      body: { cancel },
    }));
    await expect(verifySupabaseToken(token({ sub: uid }))).rejects.toBeInstanceOf(SupabaseAuthUpstreamError);
    expect(cancel).toHaveBeenCalledOnce();
  });
});