import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
const mock = vi.hoisted(() => ({ verify: vi.fn(), warn: vi.fn(), error: vi.fn(), UpstreamError: class extends Error {}, ConfigurationError: class extends Error {}, InvalidTokenError: class extends Error {} }));
vi.mock("../lib/supabase-auth", () => ({
  extractBearerToken: (header?: string) => { const value = header?.trim(); if (!value || !value.toLowerCase().startsWith("bearer ")) return ""; const token = value.slice(7).trim(); return token && !token.includes(" ") ? token : ""; },
  verifySupabaseToken: mock.verify,
  SupabaseAuthUpstreamError: mock.UpstreamError,
  SupabaseAuthConfigurationError: mock.ConfigurationError,
  SupabaseAuthInvalidTokenError: mock.InvalidTokenError,
}));
vi.mock("../lib/logger", () => ({ logger: { warn: mock.warn, error: mock.error } }));
import { optionalAuth, requireAuth } from "./auth";
beforeEach(() => vi.resetAllMocks());
function setup(authorization?: string) {
  const req = { headers: authorization ? { authorization } : {} } as Request;
  const res = {
    setHeader: vi.fn().mockReturnThis(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  } as unknown as Response;
  const next = vi.fn() as NextFunction;
  return { req, res, next };
}
describe("Supabase authentication error log privacy", () => {
  it.each(["required", "optional"])("never logs upstream error details for %s auth", async kind => {
    mock.verify.mockRejectedValue(new mock.UpstreamError("fetch failure: synthetic-sensitive-token"));
    const { req, res, next } = setup("Bearer synthetic-token");
    await (kind === "required" ? requireAuth(req, res, next) : optionalAuth(req, res, next));
    expect(mock.verify).toHaveBeenCalledWith("synthetic-token");
    expect(JSON.stringify(mock.warn.mock.calls)).not.toContain("synthetic-sensitive-token");
    if (kind === "required") expect(res.status).toHaveBeenCalledWith(502); else expect(next).toHaveBeenCalledOnce();
  });
  it("never logs configuration error details", async () => {
    mock.verify.mockRejectedValue(new mock.ConfigurationError("secret configuration detail"));
    const { req, res, next } = setup("Bearer synthetic-token");
    await requireAuth(req, res, next);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(mock.error.mock.calls)).not.toContain("secret configuration detail");
    expect(next).not.toHaveBeenCalled();
  });
  it("requires a bearer token on protected endpoints", async () => {
    const { req, res, next } = setup();
    await requireAuth(req, res, next);
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mock.verify).not.toHaveBeenCalled();
  });
});