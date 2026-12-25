import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  localGetStrict: vi.fn(),
  localPutStrict: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  getVerifiedToken: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ idb: { getStrict: mocks.localGetStrict, putStrict: mocks.localPutStrict } }));
vi.mock("@/lib/api-client", () => ({ api: { get: mocks.apiGet, post: mocks.apiPost } }));
vi.mock("@/lib/verified-auth-token", () => ({ getVerifiedAuthToken: mocks.getVerifiedToken }));

import { loadPersonalityTest, savePersonalityTest, type AppUser, type PersonalityTestData } from "./user-data";
const responses = { e1: 4, e2r: 2, a1: 5, a2r: 1, c1: 4, c2r: 2, n1: 2, n2r: 4, o1: 5, o2r: 1 };
const completed: PersonalityTestData = { answers: responses, isCompleted: true, updatedAt: Date.parse("2026-12-04T10:00:00.000Z") };
const alice: AppUser = { id: "alice", uid: "alice", displayName: "Alice", email: null, photoURL: null };
const bob: AppUser = { id: "bob", uid: "bob", displayName: "Bob", email: null, photoURL: null };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.localGetStrict.mockResolvedValue(undefined);
  mocks.localPutStrict.mockResolvedValue(undefined);
  mocks.apiGet.mockResolvedValue(null);
  mocks.apiPost.mockResolvedValue({ ok: true });
  mocks.getVerifiedToken.mockResolvedValue("supabase-access-token");
});
afterEach(() => vi.restoreAllMocks());

describe("Supabase-backed personality-test persistence", () => {
  it("keeps offline personality state isolated by authenticated account", async () => {
    await loadPersonalityTest(alice);
    await loadPersonalityTest(bob);
    expect(mocks.localGetStrict).toHaveBeenNthCalledWith(1, "settings", "personality-test:alice");
    expect(mocks.localGetStrict).toHaveBeenNthCalledWith(2, "settings", "personality-test:bob");
  });
  it("writes local progress first and syncs completed tests with the Supabase bearer token", async () => {
    await savePersonalityTest(alice, completed);
    expect(mocks.localPutStrict).toHaveBeenCalledWith("settings", { ...completed, id: "personality-test:alice" });
    expect(mocks.getVerifiedToken).toHaveBeenCalledWith("alice");
    expect(mocks.apiPost).toHaveBeenCalledWith("/api/personality/submit", { responses }, expect.objectContaining({
      headers: { Authorization: "Bearer supabase-access-token" },
    }));
  });
  it("keeps incomplete answers local and does not send partial results", async () => {
    const partial: PersonalityTestData = { answers: { e1: 4, e2r: 2 }, isCompleted: false, updatedAt: Date.now() };
    await savePersonalityTest(alice, partial);
    expect(mocks.localPutStrict).toHaveBeenCalledWith("settings", { ...partial, id: "personality-test:alice" });
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });
  it("does not sync guest data to the cloud", async () => {
    const guest: AppUser = { id: "guest-123", uid: "guest-123", displayName: "Guest", email: null, photoURL: null };
    await savePersonalityTest(guest, completed);
    expect(mocks.localPutStrict).toHaveBeenCalledWith("settings", { ...completed, id: "personality-test:guest-123" });
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });
  it("hydrates a completed result from Supabase when no local copy exists", async () => {
    mocks.apiGet.mockResolvedValue({ responses, createdAt: "2026-12-04T11:00:00.000Z" });
    const result = await loadPersonalityTest(alice);
    expect(result).toEqual({ answers: responses, isCompleted: true, updatedAt: Date.parse("2026-12-04T11:00:00.000Z") });
    expect(mocks.localPutStrict).toHaveBeenCalledWith("settings", {
      answers: responses, isCompleted: true, updatedAt: Date.parse("2026-12-04T11:00:00.000Z"), id: "personality-test:alice",
    });
  });
  it("does not use a different Supabase account token for a previous user's record", async () => {
    mocks.getVerifiedToken.mockRejectedValueOnce(new Error("account switch"));
    await loadPersonalityTest(alice);
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.localGetStrict).toHaveBeenCalledWith("settings", "personality-test:alice");
  });
  it("rejects a malformed cached record instead of treating it as valid progress", async () => {
    mocks.localGetStrict.mockResolvedValue({ id: "personality-test:alice", answers: { e1: 99 }, isCompleted: true, updatedAt: 1 });
    await expect(loadPersonalityTest(alice)).rejects.toThrow(/malformed/i);
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.localPutStrict).not.toHaveBeenCalled();
  });
  it("aborts cloud sync and surfaces an error if strict local storage write fails", async () => {
    mocks.localPutStrict.mockRejectedValueOnce(new Error("QuotaExceededError"));
    await expect(savePersonalityTest(alice, completed)).rejects.toThrow("QuotaExceededError");
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });
});
