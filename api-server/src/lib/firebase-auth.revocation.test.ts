import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./config", () => ({
  config: {
    firebase: {
      projectId: "revocation-test",
      webApiKey: "test-public-web-api-key",
      checkRevoked: true,
    },
  },
}));

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function jwksResponse(): Response {
  return new Response(JSON.stringify({ keys: [{ ...publicJwk, kid: "revocation-key" }] }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "max-age=3600" },
  });
}

function accountResponse(options: {
  uid?: string;
  disabled?: boolean;
  validSince?: string | number;
  createdAt?: string | number | null;
} = {}): Response {
  return new Response(JSON.stringify({
    users: [{
      localId: options.uid ?? "revocation-user",
      disabled: options.disabled ?? false,
      validSince: options.validSince ?? "0",
      ...(options.createdAt === null ? {} : {
        createdAt: options.createdAt ?? String(Date.now() - 60_000),
      }),
    }],
  }), { status: 200, headers: { "content-type": "application/json" } });
}

async function signedToken(uid = "revocation-user", issuedAt = Math.floor(Date.now() / 1000)): Promise<string> {
  const input = `${encode({ alg: "RS256", typ: "JWT", kid: "revocation-key" })}.${encode({
    iss: "https://securetoken.google.com/revocation-test",
    aud: "revocation-test",
    sub: uid,
    iat: issuedAt,
    exp: issuedAt + 3600,
    auth_time: issuedAt,
  })}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${Buffer.from(signature).toString("base64url")}`;
}

async function loadVerifier() {
  vi.resetModules();
  return import("./firebase-auth");
}

beforeAll(async () => {
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  privateKey = keys.privateKey;
  publicJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Firebase disabled-user and token-revocation checks", () => {
  it("rejects a disabled Firebase account after verifying its signed token", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockResolvedValueOnce(accountResponse({ disabled: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken } = await loadVerifier();
    await expect(verifyFirebaseToken(await signedToken())).rejects.toThrow("revoked or the account is disabled");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/accounts:lookup?key=");
  });

  it("rejects a token issued before Firebase's validSince revocation boundary", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockResolvedValueOnce(accountResponse({ validSince: String(now - 50) }));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken } = await loadVerifier();
    await expect(verifyFirebaseToken(await signedToken("revocation-user", now - 100)))
      .rejects.toThrow("revoked or the account is disabled");
  });

  it("accepts a current token and reuses the short-lived account status for that UID", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockResolvedValueOnce(accountResponse({ validSince: String(now - 300) }));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken } = await loadVerifier();
    expect((await verifyFirebaseToken(await signedToken("revocation-user", now - 100))).uid)
      .toBe("revocation-user");
    expect((await verifyFirebaseToken(await signedToken("revocation-user", now - 90))).uid)
      .toBe("revocation-user");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("coalesces simultaneous status lookups for the same Firebase UID", async () => {
    let releaseLookup!: () => void;
    const gate = new Promise<void>((resolve) => { releaseLookup = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("accounts:lookup")) {
        await gate;
        return accountResponse();
      }
      return jwksResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken } = await loadVerifier();
    const [firstToken, secondToken] = await Promise.all([
      signedToken("revocation-user", Math.floor(Date.now() / 1000) - 100),
      signedToken("revocation-user", Math.floor(Date.now() / 1000) - 90),
    ]);
    const first = verifyFirebaseToken(firstToken);
    const second = verifyFirebaseToken(secondToken);

    await vi.waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("accounts:lookup"))).toHaveLength(1);
    });
    releaseLookup();
    const verified = await Promise.all([first, second]);
    expect(verified.map((item) => item.uid)).toEqual(["revocation-user", "revocation-user"]);
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("accounts:lookup"))).toHaveLength(1);
  });

  it("returns the server-verified account creation time for eligibility checks", async () => {
    const createdAt = Date.now() - 60_000;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockResolvedValueOnce(accountResponse({ createdAt: String(createdAt) }));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken } = await loadVerifier();
    const verified = await verifyFirebaseToken(await signedToken());
    expect(verified.accountCreatedAt).toBe(createdAt);
  });

  it("does not invent account creation evidence when Firebase omits or malforms it", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockResolvedValueOnce(accountResponse({ createdAt: null }));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken } = await loadVerifier();
    const verified = await verifyFirebaseToken(await signedToken());
    expect(verified.uid).toBe("revocation-user");
    expect(verified.accountCreatedAt).toBeUndefined();
  });

  it("fails closed when Firebase account status cannot be retrieved", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockRejectedValueOnce(new Error("synthetic Identity Toolkit outage"));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken, FirebaseAuthUpstreamError } = await loadVerifier();
    await expect(verifyFirebaseToken(await signedToken())).rejects.toBeInstanceOf(FirebaseAuthUpstreamError);
  });

  it("rejects a lookup response that describes a different Firebase UID", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jwksResponse())
      .mockResolvedValueOnce(accountResponse({ uid: "different-user" }));
    vi.stubGlobal("fetch", fetchMock);

    const { verifyFirebaseToken, FirebaseAuthUpstreamError } = await loadVerifier();
    await expect(verifyFirebaseToken(await signedToken())).rejects.toBeInstanceOf(FirebaseAuthUpstreamError);
  });
});
