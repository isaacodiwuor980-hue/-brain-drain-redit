import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getStorage: vi.fn(() => ({ bucket: "test-bucket" })),
  ref: vi.fn((_storage: unknown, path: string) => ({ path })),
  uploadBytes: vi.fn(async () => ({ ref: { path: "uploaded" } })),
  getDownloadURL: vi.fn(async () => "https://firebasestorage.googleapis.com/v0/b/test/o/profile.png?alt=media&token=test"),
}));

vi.mock("firebase/storage", () => ({
  getStorage: mocks.getStorage,
  ref: mocks.ref,
  uploadBytes: mocks.uploadBytes,
  getDownloadURL: mocks.getDownloadURL,
}));
vi.mock("./firebase-app", () => ({
  firebaseApp: {},
  firebaseConfig: { storageBucket: "test-bucket" },
}));

import { PROFILE_IMAGE_MAX_BYTES, uploadProfileImage } from "./firebase-storage";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDownloadURL.mockResolvedValue("https://firebasestorage.googleapis.com/v0/b/test/o/profile.png?alt=media&token=test");
});
afterEach(() => vi.restoreAllMocks());

describe("profile image upload", () => {
  it("uploads an allowed image under the active user's profile path and returns its URL", async () => {
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])], "avatar.png", { type: "image/png" });
    const url = await uploadProfileImage("firebase-user_123", "avatar", file);

    expect(mocks.getStorage).toHaveBeenCalledOnce();
    expect(mocks.ref).toHaveBeenCalledWith({ bucket: "test-bucket" }, "users/firebase-user_123/profile/avatar");
    expect(mocks.uploadBytes).toHaveBeenCalledWith(
      { path: "users/firebase-user_123/profile/avatar" },
      file,
      { contentType: "image/png", cacheControl: "public, max-age=3600" },
    );
    expect(url).toContain("firebasestorage.googleapis.com");
  });

  it("rejects an invalid owner before contacting Firebase", async () => {
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])], "avatar.png", { type: "image/png" });
    await expect(uploadProfileImage("bad/user", "avatar", file)).rejects.toThrow(/authenticated user/i);
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });

  it("rejects SVG and other non-raster MIME types", async () => {
    const file = new File(["<svg/>"], "avatar.svg", { type: "image/svg+xml" });
    await expect(uploadProfileImage("firebase-user", "avatar", file)).rejects.toThrow(/JPEG, PNG or WebP/i);
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });

  it("rejects a spoofed image MIME type when the file signature does not match", async () => {
    const fakePng = new File(["not an image"], "avatar.png", { type: "image/png" });
    await expect(uploadProfileImage("firebase-user", "avatar", fakePng)).rejects.toThrow(/content does not match/i);
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });

  it("rejects empty and oversized files before uploading", async () => {
    const empty = new File([], "empty.png", { type: "image/png" });
    const oversized = new File([new Uint8Array(PROFILE_IMAGE_MAX_BYTES + 1)], "large.png", { type: "image/png" });
    await expect(uploadProfileImage("firebase-user", "avatar", empty)).rejects.toThrow(/no larger than 2 MB/i);
    await expect(uploadProfileImage("firebase-user", "cover", oversized)).rejects.toThrow(/no larger than 2 MB/i);
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });
});
