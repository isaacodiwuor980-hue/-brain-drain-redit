import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  session: null as null | { uid: string; token: string },
  changed: vi.fn(),
  getSession: vi.fn(),
  getToken: vi.fn(),
  onChanged: vi.fn(),
}));

vi.mock("./supabase-auth", () => ({
  getAuthSession: async () => mock.getSession(),
  getAuthToken: async () => mock.getToken(),
  onAuthChanged: (callback: (session: unknown) => void) => mock.onChanged(callback),
}));

import { getAuthSession, getAuthToken, onAuthChanged } from "./auth-token";

beforeEach(() => {
  mock.session = null;
  mock.getSession.mockReset();
  mock.getToken.mockReset();
  mock.onChanged.mockReset();
});

describe("Supabase Auth token acquisition", () => {
  it("returns the current account UUID and token from one session", async () => {
    mock.session = { uid: "00000000-0000-4000-8000-000000000001", token: "session-a" };
    mock.getSession.mockImplementation(async () => mock.session);
    mock.getToken.mockImplementation(async () => mock.session?.token ?? null);
    await expect(getAuthSession()).resolves.toEqual(mock.session);
    await expect(getAuthToken()).resolves.toBe("session-a");
  });
  it("does not reuse a previous account token after the session changes", async () => {
    mock.session = { uid: "00000000-0000-4000-8000-000000000001", token: "session-a" };
    mock.getSession.mockImplementation(async () => mock.session);
    mock.getToken.mockImplementation(async () => mock.session?.token ?? null);
    await expect(getAuthToken()).resolves.toBe("session-a");
    mock.session = { uid: "00000000-0000-4000-8000-000000000002", token: "session-b" };
    await expect(getAuthToken()).resolves.toBe("session-b");
    await expect(getAuthSession()).resolves.toEqual(mock.session);
  });
  it("returns null after sign-out", async () => {
    mock.getSession.mockResolvedValue(null);
    mock.getToken.mockResolvedValue(null);
    await expect(getAuthSession()).resolves.toBeNull();
    await expect(getAuthToken()).resolves.toBeNull();
  });
  it("forwards auth state updates from the Supabase session listener", async () => {
    let listener: ((session: unknown) => void) | undefined;
    mock.onChanged.mockImplementation((callback: (session: unknown) => void) => { listener = callback; return () => undefined; });
    const observed: boolean[] = [];
    const unsubscribe = await onAuthChanged(value => observed.push(value));
    listener?.({ user: { id: "00000000-0000-4000-8000-000000000001" } });
    listener?.(null);
    expect(observed).toEqual([true, false]);
    unsubscribe();
  });
});