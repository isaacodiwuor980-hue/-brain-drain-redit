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
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => { const url = String(input); const payload = url.includes("/token?grant_type=pkce") ? session() : session().user; return Promise.resolve(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })); });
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
    const [requestUrl, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(requestUrl).toBe("https://project.supabase.co/auth/v1/token?grant_type=pkce");
    expect(requestInit.method).toBe("POST");
    const requestHeaders = new Headers(requestInit.headers);
    expect(requestHeaders.get("apikey")).toBe("sb_publishable_test");
    expect(requestHeaders.get("Authorization")).toBe("Bearer sb_publishable_test");
  });

  it("sends email signup PKCE challenge in the JSON body", async () => {
    const userResponse = new Response(JSON.stringify({ id: alice, email: "alice@example.test", user_metadata: { display_name: "Alice" } }), { status: 200, headers: { "content-type": "application/json" } });
    const fetchMock = vi.fn().mockResolvedValue(userResponse);
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");
    const result = await supabaseAuth.signUpWithPassword("alice@example.test", "a-long-test-password", "Alice");
    expect(result).toBeNull();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestUrl = new URL(url);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(requestUrl.pathname).toBe("/auth/v1/signup");
    expect(requestUrl.searchParams.get("redirect_to")).toBeTruthy();
    expect(requestUrl.searchParams.has("code_challenge")).toBe(false);
    expect(body).toMatchObject({ email: "alice@example.test", password: "a-long-test-password", data: { display_name: "Alice" }, code_challenge_method: "s256" });
    expect(body.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionStorage.getItem("brain-drain.supabase.pkce.v1")).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });
  it("sends a PKCE challenge with the password reset request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");
    await supabaseAuth.resetPasswordForEmail("alice@example.test");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestUrl = new URL(url);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const redirectTo = requestUrl.searchParams.get("redirect_to");
    expect(requestUrl.pathname).toBe("/auth/v1/recover");
    expect(new URL(redirectTo!).searchParams.get("flow")).toBe("recovery");
    expect(body).toMatchObject({
      email: "alice@example.test",
      code_challenge_method: "s256",
    });
    expect(body.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionStorage.getItem("brain-drain.supabase.pkce.v1")).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });

  it("clears its one-time PKCE verifier if Supabase rejects the reset request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "rate limited" }), { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");
    await expect(supabaseAuth.resetPasswordForEmail("alice@example.test")).rejects.toThrow();
    expect(sessionStorage.getItem("brain-drain.supabase.pkce.v1")).toBeNull();
  });

  it("fails closed when PKCE verifier storage is unavailable", async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() { throw new Error("storage blocked"); },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");

    try {
      await expect(supabaseAuth.signUpWithPassword(
        "alice@example.test",
        "a-long-test-password",
        "Alice",
      )).rejects.toThrow(/requires browser session storage/i);
      await expect(supabaseAuth.signInWithGoogle())
        .rejects.toThrow(/requires browser session storage/i);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(localStorage.getItem("brain-drain.supabase.auth.v1")).toBeNull();
    } finally {
      if (originalDescriptor) Object.defineProperty(window, "sessionStorage", originalDescriptor);
      else Reflect.deleteProperty(window, "sessionStorage");
    }
  });

  it("adopts a newer cross-tab account as SIGNED_IN before refreshing", async () => {
    const bob = "00000000-0000-4000-8000-000000000002";
    const bobSession = {
      ...session(),
      access_token: "bob-access-token",
      refresh_token: "bob-refresh-token",
      user: { id: bob, email: "bob@example.test", user_metadata: { display_name: "Bob" } },
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(session()), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");
    const events: Array<{ event: string; userId: string | null }> = [];
    const unsubscribe = supabaseAuth.subscribe((event, value) => {
      events.push({ event, userId: value?.user.id ?? null });
    });

    try {
      await supabaseAuth.signInWithPassword("alice@example.test", "a-long-test-password");
      localStorage.setItem("brain-drain.supabase.auth.v1", JSON.stringify(bobSession));

      await expect(supabaseAuth.getAccessToken(bob, true)).resolves.toBe("bob-access-token");
      expect(events.at(-1)).toEqual({ event: "SIGNED_IN", userId: bob });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(supabaseAuth.getCurrentSession()?.user.id).toBe(bob);
    } finally {
      unsubscribe();
    }
  });

  it("does not overwrite a newer account when a user update completes late", async () => {
    const bob = "00000000-0000-4000-8000-000000000002";
    const bobSession = {
      ...session(),
      access_token: "bob-access-token",
      refresh_token: "bob-refresh-token",
      user: { id: bob, email: "bob@example.test", user_metadata: { display_name: "Bob" } },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(session()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }))
      // initialize() validates the persisted Alice session before updateUser.
      .mockResolvedValueOnce(new Response(JSON.stringify(session().user), {
        status: 200,
        headers: { "content-type": "application/json" },
      }))
      // Replace Alice with Bob only after the update request has started.
      .mockImplementationOnce(async () => {
        localStorage.setItem("brain-drain.supabase.auth.v1", JSON.stringify(bobSession));
        window.dispatchEvent(new StorageEvent("storage", {
          key: "brain-drain.supabase.auth.v1",
          newValue: JSON.stringify(bobSession),
        }));
        return new Response(JSON.stringify(session().user), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");

    await supabaseAuth.signInWithPassword("alice@example.test", "a-long-test-password");
    await expect(supabaseAuth.updateUser({ data: { display_name: "Alice updated" } }))
      .rejects.toThrow(/sign-in changed during this account update/i);
    expect(supabaseAuth.getCurrentSession()?.user.id).toBe(bob);
    expect(JSON.parse(localStorage.getItem("brain-drain.supabase.auth.v1") || "{}").user.id).toBe(bob);
  });

  it("rejects a non-UUID user ID returned by the Auth token endpoint", async () => {
    const badSession = { ...session(), user: { ...session().user, id: "firebase-legacy-subject" } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(badSession), { status: 200 })));
    const { supabaseAuth } = await import("./supabase-auth");
    await expect(supabaseAuth.signInWithPassword("alice@example.test", "a-long-test-password"))
      .rejects.toThrow(/Email confirmation is required/);
    expect(localStorage.getItem("brain-drain.supabase.auth.v1")).toBeNull();
  });

  it("distinguishes a cross-tab account switch from a token refresh and sign-out", async () => {
    const bob = "00000000-0000-4000-8000-000000000002";
    const { supabaseAuth } = await import("./supabase-auth");
    const events: Array<{ event: string; userId: string | null }> = [];
    const unsubscribe = supabaseAuth.subscribe((event, current) => {
      events.push({ event, userId: current?.user.id || null });
    });
    const key = "brain-drain.supabase.auth.v1";
    const bobSession = { ...session(), user: { ...session().user, id: bob } };

    try {
      localStorage.setItem(key, JSON.stringify(bobSession));
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: JSON.stringify(bobSession) }));
      expect(events.at(-1)).toEqual({ event: "SIGNED_IN", userId: bob });

      const refreshed = { ...bobSession, access_token: "rotated-access-token" };
      localStorage.setItem(key, JSON.stringify(refreshed));
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: JSON.stringify(refreshed) }));
      expect(events.at(-1)).toEqual({ event: "TOKEN_REFRESHED", userId: bob });

      localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
      expect(events.at(-1)).toEqual({ event: "SIGNED_OUT", userId: null });
    } finally {
      unsubscribe();
    }
  });

  it("does not restore a session when sign-out wins an in-flight refresh", async () => {
    let finishRefresh!: (response: Response) => void;
    const refreshResponse = new Promise<Response>((resolve) => { finishRefresh = resolve; });
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("grant_type=refresh_token")) return refreshResponse;
      if (url.includes("grant_type=password")) {
        return Promise.resolve(new Response(JSON.stringify(session()), {
          status: 200,
          headers: { "content-type": "application/json" },
        }));
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");

    await supabaseAuth.signInWithPassword("alice@example.test", "a-long-test-password");
    const refreshing = supabaseAuth.getAccessToken(alice, true);
    await Promise.resolve();

    await supabaseAuth.signOut();
    expect(supabaseAuth.getCurrentSession()).toBeNull();
    expect(localStorage.getItem("brain-drain.supabase.auth.v1")).toBeNull();

    finishRefresh(new Response(JSON.stringify(session()), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    await expect(refreshing).resolves.toBeNull();
    expect(supabaseAuth.getCurrentSession()).toBeNull();
    expect(localStorage.getItem("brain-drain.supabase.auth.v1")).toBeNull();
  });

  it("clears only the browser's cached session without calling global logout", async () => {
    localStorage.setItem("brain-drain.supabase.auth.v1", JSON.stringify(session()));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");

    expect(supabaseAuth.getCurrentSession()?.user.id).toBe(alice);
    supabaseAuth.clearLocalSession();

    expect(supabaseAuth.getCurrentSession()).toBeNull();
    expect(localStorage.getItem("brain-drain.supabase.auth.v1")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not restore a stored session when local guest selection wins in-flight Auth validation", async () => {
    const stored = session();
    localStorage.setItem("brain-drain.supabase.auth.v1", JSON.stringify(stored));

    let finishUserRequest!: (response: Response) => void;
    const userResponse = new Promise<Response>((resolve) => { finishUserRequest = resolve; });
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/auth/v1/user")) return userResponse;
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAuth } = await import("./supabase-auth");

    const initialization = supabaseAuth.initialize();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // The user explicitly selected guest while the previous account was
    // still being checked. The late /user response must not resurrect it.
    supabaseAuth.clearLocalSession();
    finishUserRequest(new Response(JSON.stringify(stored.user), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    await expect(initialization).resolves.toBeNull();
    expect(supabaseAuth.getCurrentSession()).toBeNull();
    expect(localStorage.getItem("brain-drain.supabase.auth.v1")).toBeNull();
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
