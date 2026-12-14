import { describe, expect, it } from "vitest";
import {
  signTsrgSnapshotCursor,
  TsrgSnapshotCursorError,
  verifyTsrgSnapshotCursor,
} from "./tsrg-snapshot-cursor";

const SECRET = "test-only-secret-with-more-than-thirty-two-bytes";
const VIEWER = "00000000-0000-4000-8000-000000000001";
const OTHER_VIEWER = "00000000-0000-4000-8000-000000000002";
const SNAPSHOT = "10000000-0000-4000-8000-000000000001";
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const NOW_SECONDS = Math.floor(NOW / 1000);

function payload(overrides: Record<string, unknown> = {}) {
  return {
    v: 1 as const,
    viewerId: VIEWER,
    snapshotId: SNAPSHOT,
    afterPosition: 19,
    expiresAt: NOW_SECONDS + 600,
    ...overrides,
  };
}

describe("TSRG snapshot cursor", () => {
  it("round-trips a viewer-bound snapshot position without exposing candidate data", () => {
    const token = signTsrgSnapshotCursor(payload(), SECRET, NOW);
    const verified = verifyTsrgSnapshotCursor(token, SECRET, VIEWER, NOW);

    expect(verified).toEqual(payload());
    const encodedPayload = token.split(".")[0];
    const decoded = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    expect(Object.keys(decoded).sort()).toEqual([
      "afterPosition",
      "expiresAt",
      "snapshotId",
      "v",
      "viewerId",
    ]);
    expect(token).not.toContain("post-");
  });

  it("rejects a cursor presented by a different authenticated viewer", () => {
    const token = signTsrgSnapshotCursor(payload(), SECRET, NOW);
    expect(() => verifyTsrgSnapshotCursor(token, SECRET, OTHER_VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
  });

  it("rejects a modified payload and a modified signature", () => {
    const token = signTsrgSnapshotCursor(payload(), SECRET, NOW);
    const [body, signature] = token.split(".");
    const alteredBody = body.slice(0, -1) + (body.endsWith("A") ? "B" : "A");
    expect(() => verifyTsrgSnapshotCursor(`${alteredBody}.${signature}`, SECRET, VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
    const alteredSignature = signature.slice(0, -1) + (signature.endsWith("A") ? "B" : "A");
    expect(() => verifyTsrgSnapshotCursor(`${body}.${alteredSignature}`, SECRET, VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
  });

  it("rejects non-canonical base64url spellings of an otherwise valid signature", () => {
    const token = signTsrgSnapshotCursor(payload(), SECRET, NOW);
    const [body, signature] = token.split(".");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(signature.at(-1)!);
    const alternate = alphabet[(last & 0b111100) | ((last + 1) & 0b000011)];
    const nonCanonical = `${body}.${signature.slice(0, -1)}${alternate}`;

    expect(Buffer.from(signature, "base64url")).toEqual(Buffer.from(alternate === signature.at(-1) ? signature : `${signature.slice(0, -1)}${alternate}`, "base64url"));
    expect(() => verifyTsrgSnapshotCursor(nonCanonical, SECRET, VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
  });

  it("rejects a cursor signed by a different deployment secret", () => {
    const token = signTsrgSnapshotCursor(payload(), SECRET, NOW);
    expect(() => verifyTsrgSnapshotCursor(token, "different-secret-that-is-also-long-enough", VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
  });

  it("rejects expired cursors and expiries beyond the database's 15-minute bound", () => {
    expect(() => signTsrgSnapshotCursor(
      payload({ expiresAt: NOW_SECONDS }),
      SECRET,
      NOW,
    )).toThrow(TsrgSnapshotCursorError);
    expect(() => signTsrgSnapshotCursor(
      payload({ expiresAt: NOW_SECONDS + 901 }),
      SECRET,
      NOW,
    )).toThrow(TsrgSnapshotCursorError);

    const token = signTsrgSnapshotCursor(payload(), SECRET, NOW);
    expect(() => verifyTsrgSnapshotCursor(token, SECRET, VIEWER, NOW + 601_000))
      .toThrow(TsrgSnapshotCursorError);
  });

  it("rejects malformed positions, UUIDs, extra fields and short secrets", () => {
    for (const invalid of [
      payload({ afterPosition: -2 }),
      payload({ afterPosition: 200 }),
      payload({ afterPosition: 1.5 }),
      payload({ viewerId: "not-a-uuid" }),
      payload({ snapshotId: "not-a-uuid" }),
      payload({ extra: "not-signed-by-contract" }),
    ]) {
      expect(() => signTsrgSnapshotCursor(invalid, SECRET, NOW))
        .toThrow(TsrgSnapshotCursorError);
    }

    expect(() => signTsrgSnapshotCursor(payload(), "too-short", NOW))
      .toThrow(TsrgSnapshotCursorError);
    expect(() => verifyTsrgSnapshotCursor("not.a.valid.token", SECRET, VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
  });

  it("rejects oversized tokens and invalid authenticated viewer values", () => {
    expect(() => verifyTsrgSnapshotCursor("x".repeat(2049), SECRET, VIEWER, NOW))
      .toThrow(TsrgSnapshotCursorError);
    expect(() => verifyTsrgSnapshotCursor("anything", SECRET, "not-a-uuid", NOW))
      .toThrow(TsrgSnapshotCursorError);
  });
});
