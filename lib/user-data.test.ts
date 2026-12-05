import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  localGet: vi.fn(),
  localPut: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  getIdToken: vi.fn(async () => "firebase-id-token"),
  auth: { currentUser: null as null | { uid: string; getIdToken: () => Promise<string> } },
}));
vi.mock("@/lib/db", () => ({
  idb: { get: mocks.localGet, put: mocks.localPut },
}));
vi.mock("@/lib/api-client", () => ({
  api: { get: mocks.apiGet, post: mocks.apiPost },
}));
vi.mock("@/lib/firebase-auth", () => ({ auth: mocks.auth }));

import { loadPersonalityTest, savePersonalityTest, type AppUser, type PersonalityTestData } from "./user-data";

const responses = {
  e1: 4, e2r: 2, a1: 5, a2r: 1, c1: 4,
  c2r: 2, n1: 2, n2r: 4, o1: 5, o2r: 1,
};
const completed: PersonalityTestData = { answers: responses, isCompleted: true, updatedAt: Date.parse("2026-12-04T10:00:00.000Z") };
const alice: AppUser = { id: "alice", uid: "alice", displayName: "Alice", email: null, photoURL: null };
const bob: AppUser = { id: "bob", uid: "bob", displayName: "Bob", email: null, photoURL: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.localGet.mockResolvedValue(undefined);
  mocks.localPut.mockResolvedValue(undefined);
  mocks.apiGet.mockResolvedValue(null);
  mocks.apiPost.mockResolvedValue({ ok: true });
  mocks.getIdToken.mockResolvedValue("firebase-id-token");
  mocks.auth.currentUser = { uid: "alice", getIdToken: mocks.getIdToken };
});
afterEach(() => {
  mocks.auth.currentUser = null;
});

describe("Supabase-backed personality-test persistence", () => {
  it("keeps offline personality state isolated by authenticated account", async () => {
    await loadPersonalityTest(alice);
    await loadPersonalityTest(bob);
    expect(mocks.localGet).toHaveBeenNthCalledWith(1, "settings", "personality-test:alice");
    expect(mocks.localGet).toHaveBeenNthCalledWith(2, "settings", "personality-test:bob");
  });

  it("writes local progress first and syncs only a completed test to Supabase", async () => {
    await savePersonalityTest(alice, completed);
    expect(mocks.localPut).toHaveBeenCalledWith("settings", {
      ...completed,
      id: "personality-test:alice",
    });
    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/personality/submit",
      { responses },
      expect.objectContaining({ headers: { Authorization: "Bearer firebase-id-token" } }),
    );
  });

  it("preserves incomplete answers locally without sending a partial result", async () => {
    const partial: PersonalityTestData = {
      answers: { e1: 4, e2r: 2 },
      isCompleted: false,
      updatedAt: Date.now(),
    };
    await savePersonalityTest(alice, partial);
    expect(mocks.localPut).toHaveBeenCalledWith("settings", {
      ...partial,
      id: "personality-test:alice",
    });
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });

  it("does not sync guest data to the cloud", async () => {
    const guest: AppUser = { id: "guest-123", uid: "guest-123", displayName: "Guest", email: null, photoURL: null };
    await savePersonalityTest(guest, completed);
    expect(mocks.localPut).toHaveBeenCalledWith("settings", {
      ...completed,
      id: "personality-test:guest-123",
    });
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });

  it("hydrates a completed result from Supabase when no local copy exists", async () => {
    mocks.apiGet.mockResolvedValue({
      responses,
      createdAt: "2026-12-04T11:00:00.000Z",
    });
    const result = await loadPersonalityTest(alice);
    expect(result).toEqual({
      answers: responses,
      isCompleted: true,
      updatedAt: Date.parse("2026-12-04T11:00:00.000Z"),
    });
    expect(mocks.localPut).toHaveBeenCalledWith("settings", {
      answers: responses,
      isCompleted: true,
      updatedAt: Date.parse("2026-12-04T11:00:00.000Z"),
      id: "personality-test:alice",
    });
  });

  it("does not use another Firebase account token for a previous user's data", async () => {
    mocks.auth.currentUser = { uid: "bob", getIdToken: mocks.getIdToken };
    await loadPersonalityTest(alice);
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.localGet).toHaveBeenCalledWith("settings", "personality-test:alice");
  });
});
