import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

const mock = vi.hoisted(() => ({
  verify: vi.fn(),
  warn: vi.fn(),
  AuthError: class extends Error { status = 503; retryable = true; },
}));
vi.mock("../lib/supabase-auth", () => ({
  verifySupabaseAccessToken: mock.verify,
  SupabaseAuthError: mock.AuthError,
}));
vi.mock("../lib/logger", () => ({ logger: { warn: mock.warn, error: vi.fn() } }));
import { optionalAuth, requireAuth } from "./auth";

beforeEach(() => vi.resetAllMocks());
function setup() {
  const req = { headers: { authorization: "Bearer synthetic-token" } } as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
  const next = vi.fn() as NextFunction;
  return { req, res, next };
}

describe("Supabase authentication error log privacy", () => {
  it.each(["required", "optional"])("never logs upstream error details for %s auth", async kind => {
    mock.verify.mockRejectedValue(new mock.AuthError("fetch failure: synthetic-sensitive-token"));
    const { req, res, next } = setup();
    await (kind === "required" ? requireAuth(req, res, next) : optionalAuth(req, res, next));
    expect(mock.warn.mock.calls[0][0]).not.toHaveProperty("err");
    expect(JSON.stringify(mock.warn.mock.calls)).not.toContain("synthetic-sensitive-token");
    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });
  it("never logs authentication verification failure details", async () => {
    mock.verify.mockRejectedValue(new Error("synthetic-sensitive-token"));
    const { req, res, next } = setup();
    await requireAuth(req, res, next);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(JSON.stringify(mock.warn.mock.calls)).not.toContain("synthetic-sensitive-token");
    expect(next).not.toHaveBeenCalled();
  });
});