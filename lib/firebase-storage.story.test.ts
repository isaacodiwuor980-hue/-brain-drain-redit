import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getStorage: vi.fn(() => ({ bucket: "test-bucket" })),
  ref: vi.fn((_storage: unknown, path: string) => ({ path })),
  uploadBytes: vi.fn(async () => ({ ref: { path: "uploaded" } })),
  getDownloadURL: vi.fn(async () => "https://firebasestorage.googleapis.com/v0/b/test/o/stories%2Fuser-1%2Fstory-1%2Fimage-1?alt=media&token=test"),
  deleteObject: vi.fn(async () => undefined),
}));
vi.mock("firebase/storage", () => ({
  deleteObject: mocks.deleteObject,
  getStorage: mocks.getStorage,
  ref: mocks.ref,
  uploadBytes: mocks.uploadBytes,
  getDownloadURL: mocks.getDownloadURL,
}));
vi.mock("./firebase-app", () => ({
  firebaseApp: {},
  firebaseConfig: { storageBucket: "test-bucket" },
}));

import { deleteStoryAttachmentUpload, STORY_STORAGE_FILE_LIMIT, uploadStoryAttachment } from "./firebase-storage";

const pngDataUrl = () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
  return `data:image/png;base64,${bytes.toString("base64")}`;
};
const attachment = (overrides: Record<string, unknown> = {}) => ({
  id: "image-1",
  kind: "image" as const,
  url: pngDataUrl(),
  name: "photo.png",
  mimeType: "image/png",
  sizeBytes: 9,
  createdAt: 10,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDownloadURL.mockResolvedValue("https://firebasestorage.googleapis.com/v0/b/test/o/stories%2Fuser-1%2Fstory-1%2Fimage-1?alt=media&token=test");
});
afterEach(() => vi.restoreAllMocks());

describe("Story attachment upload", () => {
  it("uploads a signature-validated image under the authenticated owner's Story path", async () => {
    const result = await uploadStoryAttachment("user-1", "story-1", attachment(), 123456);
    expect(mocks.ref).toHaveBeenCalledWith({ bucket: "test-bucket" }, "stories/user-1/story-1/image-1");
    expect(mocks.uploadBytes).toHaveBeenCalledWith(
      { path: "stories/user-1/story-1/image-1" },
      expect.any(Blob),
      expect.objectContaining({
        contentType: "image/png",
        customMetadata: { ownerId: "user-1", storyId: "story-1", visibility: "public", expiresAt: "123456" },
      }),
    );
    expect(result.url).toContain("firebasestorage.googleapis.com");
  });

  it("keeps links and inline text out of Storage uploads", async () => {
    const link = attachment({ kind: "link", url: "https://example.com" });
    const result = await uploadStoryAttachment("user-1", "story-1", link as never, 123456);
    expect(result).toBe(link);
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });

  it("rejects unsafe owner IDs, spoofed image bytes and wrong mime types", async () => {
    await expect(uploadStoryAttachment("bad/user", "story-1", attachment(), 123456)).rejects.toThrow(/invalid Story media/i);
    const fake = attachment({ url: `data:image/png;base64,${Buffer.from("not an image").toString("base64")}` });
    await expect(uploadStoryAttachment("user-1", "story-1", fake, 123456)).rejects.toThrow(/content does not match/i);
    const spoofed = attachment({ mimeType: "image/svg+xml", url: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" });
    await expect(uploadStoryAttachment("user-1", "story-1", spoofed, 123456)).rejects.toThrow(/not supported/i);
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });

  it("deletes only the exact Story attachment path when rollback is confirmed", async () => {
    await deleteStoryAttachmentUpload("user-1", "story-1", "image-1");
    expect(mocks.ref).toHaveBeenCalledWith({ bucket: "test-bucket" }, "stories/user-1/story-1/image-1");
    expect(mocks.deleteObject).toHaveBeenCalledOnce();
  });

  it("uses the same 1 MB limit exposed by the upload helper", () => {
    expect(STORY_STORAGE_FILE_LIMIT).toBe(1024 * 1024);
  });
});
