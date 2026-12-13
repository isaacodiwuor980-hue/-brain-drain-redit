import { createHmac, timingSafeEqual } from "node:crypto";

export type TsrgCursorPayload = Readonly<{
  v: 1;
  viewerId: string;
  snapshotId: string;
  position: number;
  expiresAt: number;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function signature(body: string, secret: string): Buffer {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("TSRG cursor signing secret must contain at least 32 bytes");
  }
  return createHmac("sha256", secret).update(body).digest();
}

function validatePayload(value: unknown): value is TsrgCursorPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Record<string, unknown>;
  return payload.v === 1 &&
    typeof payload.viewerId === "string" && UUID.test(payload.viewerId) &&
    typeof payload.snapshotId === "string" && UUID.test(payload.snapshotId) &&
    Number.isSafeInteger(payload.position) && (payload.position as number) >= 0 &&
    Number.isSafeInteger(payload.expiresAt) && (payload.expiresAt as number) > 0;
}

export function encodeTsrgCursor(payload: TsrgCursorPayload, secret: string): string {
  if (!validatePayload(payload)) throw new Error("Invalid TSRG cursor payload");
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${signature(body, secret).toString("base64url")}`;
}

export function decodeTsrgCursor(
  token: string,
  expectedViewerId: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): TsrgCursorPayload | null {
  if (typeof token !== "string" || token.length > 2048 || !UUID.test(expectedViewerId) ||
      !Number.isSafeInteger(nowSeconds) || nowSeconds < 0) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const expected = signature(parts[0], secret);
    const supplied = Buffer.from(parts[1], "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    const decoded = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as unknown;
    if (!validatePayload(decoded) || decoded.viewerId !== expectedViewerId ||
        decoded.expiresAt <= nowSeconds) return null;
    return decoded;
  } catch {
    return null;
  }
}
