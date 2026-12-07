import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const db = vi.hoisted(() => ({
  isConfigured: vi.fn(() => true),
  getOne: vi.fn(),
}));
const provision = vi.hoisted(() => ({
  provisionFirebaseIdentity: vi.fn(),
  isEligibleNewFirebaseAccount: vi.fn(() => true),
}));
const settings = vi.hoisted(() => ({ features: { identityProvisioningEnabled: true } }));
vi.mock("../lib/supabase", () => ({ supabase: db }));
vi.mock("../lib/identity-provisioning", () => provision);
vi.mock("../lib/config", () => ({ config: settings }));

import { lookupMappedIdentity, requireMappedIdentity } from "./identity-map";

const mappedId = "00000000-0000-4000-8000-000000000001";

function context(subject?: string) {
  const req = {
    auth: subject ? {
      uid: subject,
      accountCreatedAt: Date.now() - 60_000,
      authTime: Math.floor(Date.now() / 1000) - 30,
    } : undefined,
  } as Request & { mappedUserId?: string };
  const status = vi.fn().mockReturnThis();
  const json = vi.fn().mockReturnThis();
  const res = { status, json } as unknown as Response;
  const next = vi.fn();
  return { req, res, next, status, json };
}

afterEach(() => {
  vi.clearAllMocks();
  db.isConfigured.mockReturnValue(true);
  provision.provisionFirebaseIdentity.mockResolvedValue(mappedId);
  provision.isEligibleNewFirebaseAccount.mockReturnValue(true);
});

describe("Firebase-to-Supabase identity lookup", () => {
  it("looks up only the verified Firebase subject and returns the mapped Supabase UUID", async () => {
    db.getOne.mockResolvedValue({ supabase_uid: mappedId });
    await expect(lookupMappedIdentity("firebaseSubject_123")).resolves.toBe(mappedId);
    expect(db.getOne).toHaveBeenCalledWith("user_identity_map", {
      select: "supabase_uid",
      filters: { firebase_subject: "eq.firebaseSubject_123" },
    });
  });

  it("rejects malformed subjects before querying Supabase", async () => {
    await expect(lookupMappedIdentity("subject@example.com")).resolves.toBeNull();
    await expect(lookupMappedIdentity("x,or(user_id.eq.anything)")).resolves.toBeNull();
    expect(db.getOne).not.toHaveBeenCalled();
  });

  it("returns null for missing or malformed mappings instead of deriving a UUID", async () => {
    db.getOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ supabase_uid: "firebaseSubject_123" });
    await expect(lookupMappedIdentity("firebaseSubject_123")).resolves.toBeNull();
    await expect(lookupMappedIdentity("anotherSubject")).resolves.toBeNull();
    expect(db.getOne).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the identity service is not configured or is unavailable", async () => {
    db.isConfigured.mockReturnValue(false);
    await expect(lookupMappedIdentity("firebaseSubject_123")).rejects.toThrow("Identity service unavailable");
    db.isConfigured.mockReturnValue(true);
    db.getOne.mockRejectedValue(new Error("sensitive upstream details"));
    await expect(lookupMappedIdentity("firebaseSubject_123")).rejects.toThrow("sensitive upstream details");
  });

  it("attaches only a mapped UUID before allowing protected work", async () => {
    db.getOne.mockResolvedValue({ supabase_uid: mappedId });
    const { req, res, next, status } = context("firebaseSubject_123");
    await requireMappedIdentity(req, res, next);
    expect(req.mappedUserId).toBe(mappedId);
    expect(next).toHaveBeenCalledOnce();
    expect(status).not.toHaveBeenCalled();
  });

  it("never auto-provisions unmapped accounts while the source-level release interlock is closed", async () => {
    db.getOne.mockResolvedValue(null);
    settings.features.identityProvisioningEnabled = true;
    provision.isEligibleNewFirebaseAccount.mockReturnValue(true);
    const { req, res, next, status, json } = context("first-login-firebase-user");
    await requireMappedIdentity(req, res, next);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" });
    expect(provision.isEligibleNewFirebaseAccount).not.toHaveBeenCalled();
    expect(provision.provisionFirebaseIdentity).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("keeps unverifiable legacy unmapped accounts blocked without suggesting a recovery link", async () => {
    db.getOne.mockResolvedValue(null);
    provision.isEligibleNewFirebaseAccount.mockReturnValue(false);
    const { req, res, next, status, json } = context("legacy-unmapped-account");
    await requireMappedIdentity(req, res, next);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" });
    expect(provision.provisionFirebaseIdentity).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("blocks an unmapped caller when provisioning cannot return a UUID", async () => {
    db.getOne.mockResolvedValue(null);
    provision.provisionFirebaseIdentity.mockResolvedValueOnce(null);
    const unmapped = context("unlinked-firebase-account");
    await requireMappedIdentity(unmapped.req, unmapped.res, unmapped.next);
    expect(unmapped.status).toHaveBeenCalledWith(403);
    expect(unmapped.json).toHaveBeenCalledWith({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" });
    expect(unmapped.next).not.toHaveBeenCalled();

    const signedOut = context();
    await requireMappedIdentity(signedOut.req, signedOut.res, signedOut.next);
    expect(signedOut.status).toHaveBeenCalledWith(401);
    expect(signedOut.json).toHaveBeenCalledWith({ error: "Authentication required" });
    expect(signedOut.next).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 during identity-service failure", async () => {
    db.getOne.mockRejectedValue(new Error("do not leak database host or query"));
    const { req, res, next, status, json } = context("firebaseSubject_123");
    await requireMappedIdentity(req, res, next);
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ error: "Identity service unavailable" });
    expect(JSON.stringify(json.mock.calls)).not.toContain("database host");
    expect(next).not.toHaveBeenCalled();
  });
});
