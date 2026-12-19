import type {
  SharedRateLimitStore,
} from "../api-server/src/lib/rate-limit";

interface DurableObjectStub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

interface CounterResponse {
  count?: unknown;
  resetAtEpochSec?: unknown;
}

let cachedSecret: string | null = null;
let cachedHmacKey: Promise<CryptoKey> | null = null;

function getHmacKey(secret: string): Promise<CryptoKey> {
  if (cachedSecret !== secret || !cachedHmacKey) {
    cachedSecret = secret;
    cachedHmacKey = crypto.subtle
      .importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      )
      .catch((error) => {
        // Never poison the isolate with a permanently rejected CryptoKey promise.
        if (cachedSecret === secret) cachedHmacKey = null;
        throw error;
      });
  }
  return cachedHmacKey;
}

async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await getHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function isCounterResponse(value: unknown): value is CounterResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as CounterResponse;
  return (
    Number.isSafeInteger(candidate.count) &&
    Number(candidate.count) >= 1 &&
    Number.isSafeInteger(candidate.resetAtEpochSec) &&
    Number(candidate.resetAtEpochSec) > 0
  );
}

/**
 * Routes each HMAC digest to one of 256 SQLite-backed Durable Object shards.
 * The raw IP address never leaves the Worker or reaches Durable Object storage.
 */
export function createWorkerRateLimitStore(
  namespaceBinding: DurableObjectNamespace,
  hashSecret: string,
): SharedRateLimitStore {
  if (typeof hashSecret !== "string" || hashSecret.trim().length < 32) {
    throw new Error("RATE_LIMIT_HASH_SECRET must contain at least 32 characters.");
  }

  return {
    async consume({ key, namespace, windowMs, max }) {
      if (
        typeof key !== "string" ||
        !key ||
        typeof namespace !== "string" ||
        !namespace ||
        !Number.isSafeInteger(windowMs) ||
        windowMs < 1_000 ||
        windowMs > 86_400_000 ||
        !Number.isSafeInteger(max) ||
        max < 1 ||
        max > 1_000_000
      ) {
        throw new Error("Invalid rate-limit parameters");
      }
      const digest = await hmacSha256Hex(hashSecret, `${namespace}:${key}`);
      const shard = digest.slice(0, 2);
      const id = namespaceBinding.idFromName(`mindspool-rate-limiter:${shard}`);
      const stub = namespaceBinding.get(id);
      const response = await stub.fetch("https://rate-limit.internal/consume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: digest, windowMs, max }),
      });

      if (!response.ok) throw new Error("Shared rate-limit counter unavailable");
      const result: unknown = await response.json();
      if (!isCounterResponse(result)) {
        throw new Error("Shared rate-limit counter returned an invalid response");
      }

      return {
        count: Number(result.count),
        resetAtEpochSec: Number(result.resetAtEpochSec),
      };
    },

    async check() {
      const id = namespaceBinding.idFromName("mindspool-rate-limiter:health");
      const response = await namespaceBinding
        .get(id)
        .fetch("https://rate-limit.internal/healthz");
      return response.ok;
    },
  };
}
