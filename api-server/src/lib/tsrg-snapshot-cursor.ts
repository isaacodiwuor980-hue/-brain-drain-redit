import { createHmac, timingSafeEqual } from "node:crypto";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MIN_SECRET_BYTES = 32;
const MAX_TOKEN_LENGTH = 2_048;
const MAX_SNAPSHOT_ITEMS = 200;
const MAX_SNAPSHOT_TTL_SECONDS = 15 * 60;

export interface TsrgSnapshotCursorPayload {
  v: 1;
  viewerId: string;
  snapshotId: string;
  afterPosition: number;
  /** Unix seconds, matching the snapshot's database expiry. */
  expiresAt: number;
}

export class TsrgSnapshotCursorError extends Error {
  constructor() {
    super("Invalid or expired feed cursor");
    this.name = "TsrgSnapshotCursorError";
  }
}

function assertSecret(secret: string): Buffer {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new TsrgSnapshotCursorError();
  }
  return Buffer.from(secret, "utf8");
}

function validatePayload(
  value: unknown,
  nowSeconds: number,
): value is TsrgSnapshotCursorPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  const keys = Object.keys(payload).sort();
  const expected = ["afterPosition", "expiresAt", "snapshotId", "v", "viewerId"];
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) return false;

  return payload.v === 1 &&
    typeof payload.viewerId === "string" && UUID_PATTERN.test(payload.viewerId) &&
    typeof payload.snapshotId === "string" && UUID_PATTERN.test(payload.snapshotId) &&
    typeof payload.afterPosition === "number" &&
    Number.isSafeInteger(payload.afterPosition) &&
    payload.afterPosition >= -1 &&
    payload.afterPosition < MAX_SNAPSHOT_ITEMS &&
    typeof payload.expiresAt === "number" &&
    Number.isSafeInteger(payload.expiresAt) &&
    payload.expiresAt > nowSeconds &&
    payload.expiresAt <= nowSeconds + MAX_SNAPSHOT_TTL_SECONDS;
}

/**
 * Sign a viewer-bound cursor for one immutable server-side TSRG snapshot.
 *
 * The token contains only the snapshot UUID, position, viewer UUID and expiry.
 * It never contains candidate IDs, post bodies, vote aggregates or ranking scores.
 * The Supabase page RPC must still re-check current access for every item.
 */
export function signTsrgSnapshotCursor(
  payload: TsrgSnapshotCursorPayload,
  secret: string,
  nowMs = Date.now(),
): string {
  const secretBytes = assertSecret(secret);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (!Number.isFinite(nowMs) || nowMs < 0 || !validatePayload(payload, nowSeconds)) {
    throw new TsrgSnapshotCursorError();
  }

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", secretBytes).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

/**
 * Verify signature, strict payload shape, expiry and authenticated viewer.
 * Call only after Supabase Auth middleware has verified the current bearer token.
 */
export function verifyTsrgSnapshotCursor(
  token: string,
  secret: string,
  expectedViewerId: string,
  nowMs = Date.now(),
): TsrgSnapshotCursorPayload {
  const secretBytes = assertSecret(secret);
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    token.length > MAX_TOKEN_LENGTH ||
    !UUID_PATTERN.test(expectedViewerId) ||
    !Number.isFinite(nowMs) ||
    nowMs < 0
  ) {
    throw new TsrgSnapshotCursorError();
  }

  const parts = token.split(".");
  if (
    parts.length !== 2 ||
    !BASE64URL_PATTERN.test(parts[0]) ||
    !BASE64URL_PATTERN.test(parts[1])
  ) {
    throw new TsrgSnapshotCursorError();
  }

  const supplied = Buffer.from(parts[1], "base64url");
  if (supplied.toString("base64url") !== parts[1]) {
    throw new TsrgSnapshotCursorError();
  }
  const expected = createHmac("sha256", secretBytes).update(parts[0]).digest();
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new TsrgSnapshotCursorError();
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(parts[0], "base64url");
    // Reject non-canonical encodings instead of accepting alternate byte strings.
    if (decoded.toString("base64url") !== parts[0]) throw new Error("non-canonical");
    parsed = JSON.parse(decoded.toString("utf8"));
  } catch {
    throw new TsrgSnapshotCursorError();
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  if (
    !validatePayload(parsed, nowSeconds) ||
    parsed.viewerId.toLowerCase() !== expectedViewerId.toLowerCase()
  ) {
    throw new TsrgSnapshotCursorError();
  }

  return parsed;
}
