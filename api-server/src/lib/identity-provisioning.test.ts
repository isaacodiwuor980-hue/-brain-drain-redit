import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  config: {
    supabase: {
      url: "https://staging.example.supabase.co/",
      serviceRoleKey: "server-only-test-key",
      isConfigured: true,
    },
  },
}));

vi.mock("./config", () => ({ config: mocks.config }));
vi.mock("./supabase", () => ({ supabase: { rpc: mocks.rpc } }));

import { createHash } from "node:crypto";
import { isEligibleNewFirebaseAccount, provisionFirebaseIdentity } from "./identity-provisioning";

const subject = "firebaseSubject_123";
const mappedId = "00000000-0000-4000-8000-000000000001";
const validEligibility = () => ({
  accountCreatedAt: Date.now() - 60_000,
  authTime: Math.floor(Date.now() / 1000) - 30,
});

beforeEach(() => {
  mocks.rpc.mockResolvedValue(mappedId);
  mocks.config.supabase.isConfigured = true;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue(mappedId);
  mocks.config.supabase.isConfigured = true;
});

describe("trusted Firebase identity provisioning", () => {
  it("creates a non-interactive shadow user and delegates the binding to the restricted RPC", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: mappedId }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(provisionFirebaseIdentity(subject, validEligibility())).resolves.toBe(mappedId);

    const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://staging.example.supabase.co/auth/v1/admin/users");
    expect(request.method).toBe("POST");
    expect((request.headers as Record<string, string>).Authorization).toBe("Bearer server-only-test-key");

    const body = JSON.parse(String(request.body)) as {
      email: string;
      password: string;
      email_confirm: boolean;
      app_metadata: Record<string, string>;
    };
    const digest = createHash("sha256").update(subject).digest("hex");
    expect(body.email).toBe(`firebase-${digest}@identity.braindrain.invalid`);
    expect(body.password.length).toBeGreaterThanOrEqual(48);
    expect(body.email_confirm).toBe(true);
    expect(body.app_metadata).toEqual({
      brain_drain_identity: "firebase-v1",
      brain_drain_firebase_subject: subject,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("provision_firebase_identity", {
      p_firebase_subject: subject,
    });
  });

  it("recovers an uncertain previous create from the protected metadata via the RPC", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("already exists", { status: 422 })));
    await expect(provisionFirebaseIdentity(subject, validEligibility())).resolves.toBe(mappedId);
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it("rejects older unmapped Firebase accounts without creating a shadow user", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(provisionFirebaseIdentity(subject, {
      accountCreatedAt: Date.now() - 25 * 60 * 60 * 1000,
      authTime: Math.floor(Date.now() / 1000),
    })).rejects.toThrow("Identity service unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects missing or stale recent-authentication evidence", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(provisionFirebaseIdentity(subject, {
      accountCreatedAt: Date.now() - 60_000,
    })).rejects.toThrow("Identity service unavailable");
    await expect(provisionFirebaseIdentity(subject, {
      accountCreatedAt: Date.now() - 60_000,
      authTime: Math.floor(Date.now() / 1000) - 301,
    })).rejects.toThrow("Identity service unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("accepts only recent, server-verifiable account and authentication timestamps", () => {
    const now = Date.now();
    expect(isEligibleNewFirebaseAccount({
      accountCreatedAt: now - 1_000,
      authTime: Math.floor(now / 1000) - 1,
    }, now)).toBe(true);
    expect(isEligibleNewFirebaseAccount({
      accountCreatedAt: now - 25 * 60 * 60 * 1000,
      authTime: Math.floor(now / 1000) - 1,
    }, now)).toBe(false);
    expect(isEligibleNewFirebaseAccount({
      accountCreatedAt: now - 1_000,
      authTime: Math.floor(now / 1000) - 301,
    }, now)).toBe(false);
  });

  it("fails closed on unexpected Auth Admin failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("upstream detail", { status: 500 })));
    await expect(provisionFirebaseIdentity(subject, validEligibility())).rejects.toThrow("Identity service unavailable");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed subjects and missing server configuration", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(provisionFirebaseIdentity("not a valid subject")).rejects.toThrow("Identity service unavailable");
    expect(fetchMock).not.toHaveBeenCalled();

    mocks.config.supabase.isConfigured = false;
    await expect(provisionFirebaseIdentity(subject, validEligibility())).rejects.toThrow("Identity service unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not accept malformed UUID output from the database function", async () => {
    mocks.rpc.mockResolvedValue("firebase-user-id");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 201 })));
    await expect(provisionFirebaseIdentity(subject, validEligibility())).rejects.toThrow("Identity service unavailable");
  });
});
