import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Phone-verification route invariants:
 *   * without a provider (or without the hashing secret) nothing is created and
 *     the answer says why — no fake "code sent" response;
 *   * the code never appears in a response body;
 *   * the only thing that ever proves verification is the database's `verified`
 *     status; every other outcome maps to an honest error.
 */

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  flag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
  send: vi.fn(),
  transport: null as null | { send: (to: string, message: string) => Promise<void> },
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get phoneVerification() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get phoneVerificationEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => true,
    getOne: async (_table: string, options: { filters?: { name?: string } }) => {
      const name = options?.filters?.name ?? "";
      if (name === "eq.phone_verification_v1") return state.flag;
      return { enabled: false };
    },
    rpc: state.rpc,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(
      message: string,
      public status: number,
      public body?: unknown,
    ) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth.uid) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    req.auth = { uid: state.auth.uid };
    next();
  },
}));

vi.mock("../lib/sms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/sms")>();
  return {
    ...actual,
    getSmsTransport: () => state.transport,
  };
});

const { SupabaseError } = await import("../lib/supabase");
const { default: router } = await import("./phone-verification");

let server: Server;
let baseUrl = "";

const PHONE = "+254712345678";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address === "object" && address) baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  state.sourceGate = true;
  state.envGate = true;
  state.flag.enabled = true;
  state.auth.uid = "00000000-0000-4000-8000-00000000000a";
  state.rpc.mockReset();
  state.send.mockReset();
  state.transport = { send: state.send };
  process.env.PHONE_HASH_SECRET = "test-secret-value-0123456789";
});

afterEach(() => {
  delete process.env.PHONE_HASH_SECRET;
  delete process.env.SMS_PROVIDER_URL;
  delete process.env.SMS_PROVIDER_TOKEN;
});

function post(path: string, body: unknown) {
  return fetch(`${baseUrl}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/phone/verification/request", () => {
  it("fails closed behind source, env, and server feature flags", async () => {
    state.sourceGate = false;
    state.envGate = true;
    state.flag.enabled = true;
    expect((await post("/phone/verification/request", { phone: PHONE })).status).toBe(404);
    expect((await post("/phone/verification/confirm", { phone: PHONE, code: "123456" })).status).toBe(404);

    state.sourceGate = true;
    state.envGate = false;
    expect((await post("/phone/verification/request", { phone: PHONE })).status).toBe(404);
    expect((await post("/phone/verification/confirm", { phone: PHONE, code: "123456" })).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("is closed until the server feature flag is on", async () => {
    state.flag.enabled = false;
    const response = await post("/phone/verification/request", { phone: PHONE });
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("answers 503 when no SMS provider is configured, without creating a request", async () => {
    state.transport = null;
    const response = await post("/phone/verification/request", { phone: PHONE });
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.code).toBe("SMS_PROVIDER_NOT_CONFIGURED");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("answers 503 when the hashing secret is missing", async () => {
    delete process.env.PHONE_HASH_SECRET;
    const response = await post("/phone/verification/request", { phone: PHONE });
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.code).toBe("PHONE_VERIFICATION_NOT_CONFIGURED");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects a number that is not international format", async () => {
    const response = await post("/phone/verification/request", { phone: "0712345678" });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("INVALID_PHONE");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("sends a code once, digests both values, and never echoes the code", async () => {
    state.rpc.mockResolvedValue({
      request_id: "11111111-1111-4111-8111-111111111111",
      expires_at: "2026-12-17T10:10:00.000Z",
    });

    const response = await post("/phone/verification/request", { phone: PHONE });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body).toMatchObject({
      requestId: "11111111-1111-4111-8111-111111111111",
      delivery: "sms",
      expiresInSeconds: 600,
    });
    expect(JSON.stringify(body)).not.toMatch(/\b\d{6}\b/u);

    expect(state.send).toHaveBeenCalledTimes(1);
    const [to, message] = state.send.mock.calls[0] as [string, string];
    expect(to).toBe(PHONE);
    const code = /\b(\d{6})\b/u.exec(message)?.[1];
    expect(code).toBeTruthy();

    const args = state.rpc.mock.calls[0][1] as Record<string, unknown>;
    expect(args.p_owner).toBe("00000000-0000-4000-8000-00000000000a");
    expect(args.p_phone_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(args.p_code_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(args.p_code_hash).not.toContain(code as string);
  });

  it("reports a delivery failure instead of claiming the code was sent", async () => {
    state.rpc.mockResolvedValue({ request_id: "r", expires_at: "2026-12-17T10:10:00.000Z" });
    state.send.mockRejectedValue(new Error("carrier down"));

    const response = await post("/phone/verification/request", { phone: PHONE });
    expect(response.status).toBe(502);
    expect((await response.json()).code).toBe("SMS_DELIVERY_FAILED");
  });

  it("maps an inactive account to 403", async () => {
    state.rpc.mockRejectedValue(
      new SupabaseError("denied", 400, JSON.stringify({ code: "42501" })),
    );
    const response = await post("/phone/verification/request", { phone: PHONE });
    expect(response.status).toBe(403);
    expect(state.send).not.toHaveBeenCalled();
  });
});

describe("POST /api/phone/verification/confirm", () => {
  it("requires a six-digit code", async () => {
    const response = await post("/phone/verification/confirm", { phone: PHONE, code: "12" });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("INVALID_CODE");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("accepts only the database's verified status", async () => {
    state.rpc.mockResolvedValue({ status: "verified", verified_at: "2026-12-17T10:05:00.000Z" });
    const response = await post("/phone/verification/confirm", { phone: PHONE, code: "123456" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      verified: true,
      verifiedAt: "2026-12-17T10:05:00.000Z",
    });
  });

  it("reports a mismatch with the remaining attempts", async () => {
    state.rpc.mockResolvedValue({ status: "mismatch", attempts_left: 3 });
    const response = await post("/phone/verification/confirm", { phone: PHONE, code: "000000" });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body).toMatchObject({ code: "CODE_MISMATCH", attemptsLeft: 3 });
  });

  it("reports a locked request as 429 and an expired one as 410", async () => {
    state.rpc.mockResolvedValue({ status: "locked" });
    const locked = await post("/phone/verification/confirm", { phone: PHONE, code: "000000" });
    expect(locked.status).toBe(429);
    expect((await locked.json()).code).toBe("CODE_LOCKED");

    state.rpc.mockResolvedValue({ status: "expired" });
    const expired = await post("/phone/verification/confirm", { phone: PHONE, code: "000000" });
    expect(expired.status).toBe(410);
    expect((await expired.json()).code).toBe("CODE_EXPIRED");
  });

  it("never answers verified without a status from storage", async () => {
    state.rpc.mockResolvedValue(null);
    const response = await post("/phone/verification/confirm", { phone: PHONE, code: "123456" });
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.verified).toBeUndefined();
  });
});
