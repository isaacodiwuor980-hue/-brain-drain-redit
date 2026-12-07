/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./env", () => ({
  env: { supabase: { url: "https://project.supabase.co", publishableKey: "sb_publishable_test" } },
}));

const alice = "00000000-0000-4000-8000-000000000001";
function session() {
  return {
    access_token: "access-token",
    refresh_token: "refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: alice, email: "alice@example.test", user_metadata: { display_name: "Alice" } },
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn());
  window.history.replaceState({}, "", "/");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Supabase Auth PKCE lifecycle", () => {
  it("exchanges a password recovery code and raises PASSWORD_RECOVERY", async () => {
    sessionStorage.setItem("brain-drain.supabase.pkce.v1", "synthetic-pkce-verifier");
    window.history.replaceState({}, "", "/?code=recovery-code&flow=recovery");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(session()), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { supabaseAuth } = await import("./supabase-auth");
    const events: string[] = [];
    supabaseAuth.subscribe(event => events.push(event));
    const result = await supabaseAuth.initialize();

    expect(result?.user.id).toBe(alice);
    expect(events).toContain("PASSWORD_RECOVERY");
    expect(events).toContain("INITIAL_SESSION");
    expect(sessionStorage.getItem("brain-drain.supabase.pkce.v1")).toBeNull();
    expect(window.location.search).toBe("");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://project.supabase.co/auth/v1/token?grant_type=pkce",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          apikey: "sb_publishable_test",
          Authorization: "Bearer sb_publishable_test",
        }),
      }),
    );
  });

  it("marks the password recovery email redirect so the callback opens the password form", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");
    await supabaseAuth.resetPasswordForEmail("alice@example.test");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL("https://project.supabase.co/auth/v1/" + url.slice(url.indexOf("/auth/v1/") + "/auth/v1/".length));
    const redirectTo = parsed.searchParams.get("redirect_to");
    expect(redirectTo).toBeTruthy();
    expect(new URL(redirectTo!).searchParams.get("flow")).toBe("recovery");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({ apikey: "sb_publishable_test" }),
    });
  });

  it("does not accept a missing or mismatched local PKCE verifier", async () => {
    sessionStorage.removeItem("brain-drain.supabase.pkce.v1");
    window.history.replaceState({}, "", "/?code=callback-code");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");
    await expect(supabaseAuth.initialize()).rejects.toThrow(/different browser session/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
