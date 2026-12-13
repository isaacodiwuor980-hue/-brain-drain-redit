import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
const mocks = vi.hoisted(() => ({ getOne: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({ supabase: mocks }));
import { requireMappedIdentity } from "./identity-map";
import { requireServerFeature } from "./server-feature-flag";
function response() { const res = { status: vi.fn(), json: vi.fn() }; res.status.mockReturnValue(res); return res as unknown as express.Response; }
beforeEach(() => { mocks.getOne.mockReset(); mocks.isConfigured.mockReturnValue(true); });
describe("staging-only P0 gates", () => {
  it("rejects non-UUID legacy subjects without looking up a mapping", () => {
    const res = response(), next = vi.fn();
    requireMappedIdentity({ auth: { uid: "legacy-firebase-subject" } } as express.Request, res, next);
    expect(res.status).toHaveBeenCalledWith(403); expect(next).not.toHaveBeenCalled(); expect(mocks.getOne).not.toHaveBeenCalled();
  });
  it("uses a verified Supabase UUID directly as application identity", () => {
    const uid = "00000000-0000-4000-8000-000000000001";
    const req = { auth: { uid } } as express.Request, res = response(), next = vi.fn();
    requireMappedIdentity(req, res, next);
    expect(req.mappedUserId).toBe(uid); expect(next).toHaveBeenCalledOnce(); expect(mocks.getOne).not.toHaveBeenCalled();
  });
  it("ignores a client flag when the server flag is off or absent", async () => {
    const res = response(), next = vi.fn(); mocks.getOne.mockResolvedValue({ enabled: false });
    await requireServerFeature("tsrg_phase2_authority_gating")({ headers: { "x-enable-feature": "true" } } as unknown as express.Request, res, next);
    expect(res.status).toHaveBeenCalledWith(404); expect(next).not.toHaveBeenCalled();
    mocks.getOne.mockResolvedValue(null);
    await requireServerFeature("tsrg_phase2_authority_gating")({} as express.Request, response(), next);
    expect(next).not.toHaveBeenCalled();
  });
  it("fails closed on database errors", async () => {
    const res = response(), next = vi.fn(); mocks.getOne.mockRejectedValue(new Error("unavailable"));
    await requireServerFeature("tsrg_phase2_authority_gating")({} as express.Request, res, next);
    expect(res.status).toHaveBeenCalledWith(503); expect(next).not.toHaveBeenCalled();
  });
});