/**
 * Phone-verification primitives: normalisation, secret hashing and the SMS
 * transport adapter.
 *
 * Two rules:
 *   * the plaintext phone number and the code never reach storage — only
 *     HMAC-SHA256 digests keyed by a server secret;
 *   * there is no fallback transport. When no provider is configured,
 *     `getSmsTransport()` returns null and the route answers honestly instead of
 *     pretending a message was sent.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export interface SmsTransport {
  /** Deliver one verification message. Must reject on any non-2xx answer. */
  send(to: string, message: string): Promise<void>;
}

const E164 = /^\+[1-9]\d{7,14}$/;

/** Normalise user input to E.164, or null when it cannot be a phone number. */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim().replace(/[\s()-]/g, "");
  if (!E164.test(trimmed)) return null;
  return trimmed;
}

/** The key used for phone/code digests. Missing secret = the feature cannot run. */
export function hashSecret(): string | null {
  const secret = process.env.PHONE_HASH_SECRET;
  if (!secret || secret.length < 16) return null;
  return secret;
}

function digest(secret: string, purpose: string, value: string): string {
  return createHmac("sha256", secret).update(`${purpose}:${value}`).digest("hex");
}

export function phoneDigest(phone: string, secret: string): string {
  return digest(secret, "phone", phone);
}

export function codeDigest(phone: string, code: string, secret: string): string {
  return digest(secret, "code", `${phone}:${code}`);
}

/** Constant-time comparison for two hex digests. */
export function digestsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

/** Six digits, uniform. Never logged, returned, or stored in plaintext. */
export function generateVerificationCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function verificationMessage(code: string): string {
  return `MindSpool verification code: ${code}. It expires in 10 minutes. If you did not request it, ignore this message.`;
}

/**
 * Provider adapter. Configure both variables to enable:
 *   SMS_PROVIDER_URL   — an HTTPS endpoint that accepts { to, message }
 *   SMS_PROVIDER_TOKEN — bearer token for that endpoint
 * Anything less and this returns null, which the route reports as
 * PROVIDER_NOT_CONFIGURED.
 */
const SMS_REQUEST_TIMEOUT_MS = 10_000;

export function getSmsTransport(): SmsTransport | null {
  const url = process.env.SMS_PROVIDER_URL;
  const token = process.env.SMS_PROVIDER_TOKEN;
  if (!url || !token) return null;

  return {
    async send(to: string, message: string): Promise<void> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SMS_REQUEST_TIMEOUT_MS);
      let response: Response | null = null;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ to, message }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`SMS provider rejected the message (${response.status})`);
        }
      } finally {
        clearTimeout(timer);
        await response?.body?.cancel?.().catch(() => undefined);
      }
    },
  };
}
