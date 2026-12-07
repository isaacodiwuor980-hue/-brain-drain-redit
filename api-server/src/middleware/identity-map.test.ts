import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { lookupMappedIdentity, requireMappedIdentity } from "./identity-map";

const validId = "00000000-0000-4000-8000-000000000001";
function context(uid?: string) {
  const req = { auth: uid ? { uid } : undefined } as Request & { mappedUserId?: string };
  const status = vi.fn().mockReturnThis();
  const json = vi.fn().mockReturnThis();
  const res = { status, json } as unknown as Response;
  const next = vi.fn();
  return { req, res, next, status, json };
}
afterEach(() => vi.clearAllMocks());

describe("Supabase-native application identity", () => {
  it("uses the verified Supabase Auth UUID directly without a secondary lookup", async () => {
    await expect(lookupMappedIdentity(validId)).resolves.toBe(validId);
  });
  it("rejects non-UUID legacy Firebase subjects instead of deriving an owner", async () => {
    for (const value of ["legacy-firebase-uid", "person@example.test", "x,or(user_id.eq.anything)"]) {
      await expect(lookupMappedIdentity(value)).resolves.toBeNull();
    }
  });
  it("attaches the canonical UUID before protected work", () => {
    const { req, res, next, status } = context(validId);
    requireMappedIdentity(req, res, next);
    expect(req.mappedUserId).toBe(validId);
    expect(next).toHaveBeenCalledOnce();
    expect(status).not.toHaveBeenCalled();
  });
  it("rejects malformed and missing identities before protected work", () => {
    const malformed = context("legacy-user");
    requireMappedIdentity(malformed.req, malformed.res, malformed.next);
    expect(malformed.status).toHaveBeenCalledWith(403);
    expect(malformed.json).toHaveBeenCalledWith({ error: "Authenticated account identity is invalid" });
    expect(malformed.next).not.toHaveBeenCalled();

    const missing = context();
    requireMappedIdentity(missing.req, missing.res, missing.next);
    expect(missing.status).toHaveBeenCalledWith(401);
    expect(missing.json).toHaveBeenCalledWith({ error: "Authentication required" });
    expect(missing.next).not.toHaveBeenCalled();
  });
});
