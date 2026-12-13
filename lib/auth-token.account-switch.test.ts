import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string }; access_token: string },
  getSession: vi.fn(),
  getAccessToken: vi.fn(),
  getCurrentSession: vi.fn(),
  initialize: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock("./supabase-auth", () => ({
  supabaseAuth: {
    getSession: state.getSession,
    getAccessToken: state.getAccessToken,
    getCurrentSession: state.getCurrentSession,
    initialize: state.initialize,
    subscribe: state.subscribe,
  },
}));
import { getAuthSession, getAuthToken } from "./auth-token";

const aliceId = "00000000-0000-4000-8000-000000000001";
const bobId = "00000000-0000-4000-8000-000000000002";
beforeEach(() => {
  vi.clearAllMocks();
  state.session = null;
  state.getSession.mockImplementation(async () => state.session);
  state.getCurrentSession.mockImplementation(() => state.session);
  state.getAccessToken.mockImplementation(async (uid: string) => state.session?.user.id === uid ? state.session.access_token : null);
  state.initialize.mockResolvedValue(null);
  state.subscribe.mockReturnValue(vi.fn());
});

describe("Supabase token acquisition during account changes", () => {
  it("does not return an earlier account token after a session switch", async () => {
    state.session = { user: { id: aliceId }, access_token: "token-a" };
    let finish!: (token: string) => void;
    state.getAccessToken.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    const pending = getAuthToken();
    await vi.waitFor(() => expect(state.getAccessToken).toHaveBeenCalled());
    state.session = { user: { id: bobId }, access_token: "token-b" };
    finish("token-a");
    await expect(pending).resolves.toBeNull();
  });
  it("rejects a token if the account signs out before acquisition completes", async () => {
    state.session = { user: { id: aliceId }, access_token: "token-a" };
    let finish!: (token: string) => void;
    state.getAccessToken.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    const pending = getAuthSession();
    await vi.waitFor(() => expect(state.getAccessToken).toHaveBeenCalled());
    state.session = null;
    finish("token-a");
    await expect(pending).resolves.toBeNull();
  });
  it("returns a token only while the same Supabase user remains current", async () => {
    state.session = { user: { id: aliceId }, access_token: "token-a" };
    await expect(getAuthToken()).resolves.toBe("token-a");
    await expect(getAuthSession()).resolves.toEqual({ uid: aliceId, token: "token-a" });
  });
});
