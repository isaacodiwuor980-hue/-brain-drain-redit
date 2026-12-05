import { describe, expect, it } from "vitest";
import { hasValidStoryMediaSignature } from "./stories";

const signature = (values: number[], suffix: number[] = []) => Buffer.from([...values, ...suffix]);

describe("Story media content validation", () => {
  it("accepts files whose bytes match the declared MIME type", () => {
    expect(hasValidStoryMediaSignature(signature([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg")).toBe(true);
    expect(hasValidStoryMediaSignature(signature([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png")).toBe(true);
    expect(hasValidStoryMediaSignature(signature([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), "image/webp")).toBe(true);
    expect(hasValidStoryMediaSignature(Buffer.from("GIF89a"), "image/gif")).toBe(true);
    expect(hasValidStoryMediaSignature(signature([0, 0, 0, 0], [0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), "video/mp4")).toBe(true);
    expect(hasValidStoryMediaSignature(signature([0x1a, 0x45, 0xdf, 0xa3]), "video/webm")).toBe(true);
    expect(hasValidStoryMediaSignature(Buffer.from("%PDF-1.7"), "application/pdf")).toBe(true);
  });

  it("rejects a spoofed content type and malformed or undersized payloads", () => {
    expect(hasValidStoryMediaSignature(Buffer.from("<html>not a jpeg</html>"), "image/jpeg")).toBe(false);
    expect(hasValidStoryMediaSignature(Buffer.from("GIF89a"), "image/png")).toBe(false);
    expect(hasValidStoryMediaSignature(Buffer.from([0xff, 0xd8]), "image/jpeg")).toBe(false);
    expect(hasValidStoryMediaSignature(Buffer.from(""), "application/pdf")).toBe(false);
    expect(hasValidStoryMediaSignature(Buffer.from("%PDF-"), "application/x-msdownload")).toBe(false);
  });
});
