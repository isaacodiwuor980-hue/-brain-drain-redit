import { afterEach, beforeAll, expect, it, vi } from "vitest";

vi.mock("./config", () => ({ config: { firebase: { projectId: "rotation-test" } } }));

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function jwksResponse(keys: Array<JsonWebKey & { kid: string }>, maxAge = 3600): Response {
  return new Response(JSON.stringify({ keys }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": `max-age=${maxAge}` },
  });
}

async function signedToken(kid: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode({
    iss: "https://securetoken.google.com/rotation-test",
    aud: "rotation-test",
    sub: "synthetic",
    iat: now,
    exp: now + 300,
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

it("does not trust an expired cached key removed from a successful JWKS refresh", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

  const fetchMock = vi.fn()
    .mockResolvedValueOnce(jwksResponse([{ ...publicJwk, kid: "synthetic-rotation-key" }], 1))
    .mockResolvedValueOnce(jwksResponse([], 1));
  vi.stubGlobal("fetch", fetchMock);

  const { verifyFirebaseToken } = await loadVerifier();
  const token = await signedToken("synthetic-rotation-key");
  expect((await verifyFirebaseToken(token)).uid).toBe("synthetic");

  await vi.advanceTimersByTimeAsync(2_000);
  await expect(verifyFirebaseToken(token)).rejects.toThrow("Firebase public key not found");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("does not refetch the JWKS for attacker-controlled unknown key IDs while the key set is fresh", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    jwksResponse([{ ...publicJwk, kid: "published-key" }]),
  );
  vi.stubGlobal("fetch", fetchMock);

  const { verifyFirebaseToken } = await loadVerifier();
  expect((await verifyFirebaseToken(await signedToken("published-key"))).uid).toBe("synthetic");
  await expect(verifyFirebaseToken(await signedToken("unpublished-key-a"))).rejects.toThrow("Firebase public key not found");
  await expect(verifyFirebaseToken(await signedToken("unpublished-key-b"))).rejects.toThrow("Firebase public key not found");

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("coalesces concurrent unknown-key refreshes into one JWKS request", async () => {
  let releaseFetch!: () => void;
  const gate = new Promise<void>((resolve) => { releaseFetch = resolve; });
  const fetchMock = vi.fn(async () => {
    await gate;
    return jwksResponse([{ ...publicJwk, kid: "published-key" }]);
  });
  vi.stubGlobal("fetch", fetchMock);

  const { verifyFirebaseToken } = await loadVerifier();
  const token = await signedToken("not-yet-published");
  const checks = Array.from({ length: 8 }, () => verifyFirebaseToken(token));

  await Promise.resolve();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  releaseFetch();

  const settled = await Promise.allSettled(checks);
  expect(settled.every((result) => result.status === "rejected")).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("backs off after a failed JWKS refresh instead of retrying once per invalid token", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new Error("synthetic upstream outage"));
  vi.stubGlobal("fetch", fetchMock);

  const { verifyFirebaseToken } = await loadVerifier();
  await expect(verifyFirebaseToken(await signedToken("unknown-key-a"))).rejects.toThrow("Firebase public keys unavailable");
  await expect(verifyFirebaseToken(await signedToken("unknown-key-b"))).rejects.toThrow("Firebase public keys unavailable");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
