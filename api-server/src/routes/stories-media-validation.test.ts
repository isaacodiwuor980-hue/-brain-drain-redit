import { describe, expect, it, vi } from "vitest";
import { hasValidStoryMediaSignature, storageRequest } from "./stories";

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


describe("Story Storage request deadlines", () => {
  it("keeps the timeout active while consuming the response body", async () => {
    const response = new Response("pending body");
    vi.spyOn(response, "arrayBuffer").mockImplementation(
      () => new Promise<ArrayBuffer>(() => undefined),
    );
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetchMock);

    try {
      await expect(storageRequest("object/test", { method: "GET" }, 10))
        .rejects.toMatchObject({ name: "AbortError" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(response.arrayBuffer).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns a fully buffered response when the body arrives before the deadline", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      const response = await storageRequest("object/test", { method: "GET" }, 100);
      expect(await response.json()).toEqual({ ok: true });
      expect(response.status).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
