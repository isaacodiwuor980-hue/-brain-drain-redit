import { describe, expect, it } from "vitest";
import { decodeTsrgCursor, encodeTsrgCursor } from "./tsrg-cursor";

const secret = "test-only-signing-secret-with-more-than-32-bytes";
const payload = {
  v: 1 as const,
  viewerId: "11111111-1111-4111-8111-111111111111",
  snapshotId: "22222222-2222-4222-8222-222222222222",
  position: 19,
  expiresAt: 2_000_000_000,
};

describe("TSRG opaque snapshot cursor", () => {
  it("round-trips a viewer-bound cursor", () => {
    const token = encodeTsrgCursor(payload, secret);
    expect(decodeTsrgCursor(token, payload.viewerId, secret, 1_900_000_000)).toEqual(payload);
  });

  it("rejects a cursor replayed by another viewer", () => {
    const token = encodeTsrgCursor(payload, secret);
    expect(decodeTsrgCursor(token, "33333333-3333-4333-8333-333333333333", secret, 1_900_000_000)).toBeNull();
  });

  it("rejects tampering, truncation, expiry and malformed payloads", () => {
    const token = encodeTsrgCursor(payload, secret);
    expect(decodeTsrgCursor(token + "x", payload.viewerId, secret, 1_900_000_000)).toBeNull();
    expect(decodeTsrgCursor(token.split(".")[0], payload.viewerId, secret, 1_900_000_000)).toBeNull();
    expect(decodeTsrgCursor(token, payload.viewerId, secret, payload.expiresAt)).toBeNull();
    expect(() => encodeTsrgCursor({ ...payload, position: -1 }, secret)).toThrow();
  });

  it("requires a high-entropy signing secret", () => {
    expect(() => encodeTsrgCursor(payload, "short")).toThrow();
    expect(decodeTsrgCursor("bad.token", payload.viewerId, "short")).toBeNull();
  });
});
