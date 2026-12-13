import { afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }));
vi.mock("../api-client", () => ({
  api: mock,
  ApiError: class MockApiError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

import { ApiError } from "../api-client";
import {
  createSharedStory,
  decodeStoryMediaDataUrl,
  isSharedStoriesFeatureDisabled,
  listSharedStories,
  markSharedStoryViewed,
} from "./stories";

afterEach(() => vi.clearAllMocks());

const storyCreatedAt = Date.now();
const story = {
  id: "story-1",
  userId: "00000000-0000-4000-8000-000000000001",
  authorName: "Member",
  type: "note" as const,
  content: "A shared thought",
  createdAt: storyCreatedAt,
  expiresAt: storyCreatedAt + 24 * 60 * 60 * 1000,
  isViewed: false,
  isOwn: true,
  attachments: [],
};

describe("Supabase shared Stories client", () => {
  it("allows local-only mode only for the explicit server feature-off response", () => {
    expect(isSharedStoriesFeatureDisabled(new ApiError("off", 404, { code: "FEATURE_DISABLED" }))).toBe(true);
    expect(isSharedStoriesFeatureDisabled(new ApiError("missing", 404, { code: "STORY_NOT_FOUND" }))).toBe(false);
    expect(isSharedStoriesFeatureDisabled(new ApiError("unavailable", 503, { code: "STORIES_SERVICE_UNAVAILABLE" }))).toBe(false);
    expect(isSharedStoriesFeatureDisabled(new Error("network"))).toBe(false);
  });

  it("reads public Stories without a token and validates the source", async () => {
    mock.get.mockResolvedValue({ stories: [story], source: "supabase" });
    await expect(listSharedStories()).resolves.toEqual([story]);
    expect(mock.get).toHaveBeenCalledWith("/api/stories", expect.objectContaining({
      cache: "no-store",
      retries: 0,
      headers: undefined,
    }));
    mock.get.mockResolvedValueOnce({ stories: [], source: "indexeddb" });
    await expect(listSharedStories()).rejects.toThrow("Invalid shared Stories response");
  });

  it("decodes media and rejects mismatched, unsupported, or oversized payloads", () => {
    expect(decodeStoryMediaDataUrl("data:image/png;base64,iVBORw0KGgo=").bytes.byteLength).toBe(8);
    expect(() => decodeStoryMediaDataUrl("data:image/png;base64,iVBORw0KGgo=", "image/jpeg")).toThrow();
    expect(() => decodeStoryMediaDataUrl("data:text/html;base64,PGgxPg==")).toThrow();
    const oversized = btoa("x".repeat(10 * 1024 * 1024 + 1));
    expect(() => decodeStoryMediaDataUrl(`data:image/png;base64,${oversized}`)).toThrow("10 MB");
  });

  it("uploads media as raw bytes and creates the Story only after all uploads are confirmed", async () => {
    const path = "00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.png";
    mock.request.mockResolvedValue({ path, mimeType: "image/png", sizeBytes: 8 });
    mock.post.mockResolvedValue({ story: { ...story, type: "media", attachments: [{
      id: "attachment-1", kind: "image", url: "https://signed.example/story.png",
      mimeType: "image/png", sizeBytes: 8, createdAt: storyCreatedAt,
    }] } });

    const result = await createSharedStory({
      id: "story-1",
      type: "media",
      content: "With a picture",
      attachments: [{
        id: "attachment-1",
        kind: "image",
        url: "data:image/png;base64,iVBORw0KGgo=",
        mimeType: "image/png",
        sizeBytes: 8,
        createdAt: 1796371200000,
      }],
    }, "supabase-access-token");

    expect(mock.request).toHaveBeenCalledWith("/api/stories/media", expect.objectContaining({
      method: "POST",
      headers: { Authorization: "Bearer supabase-access-token", "Content-Type": "image/png" },
      retries: 0,
    }));
    expect(mock.post).toHaveBeenCalledWith("/api/stories", expect.objectContaining({
      id: "story-1",
      attachments: [expect.objectContaining({ url: path })],
    }), expect.any(Object));
    expect(result.id).toBe("story-1");
  });

  it("queues earlier uploads when a later media upload fails before publication", async () => {
    const path = "00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.png";
    mock.request
      .mockResolvedValueOnce({
        path,
        mimeType: "image/png",
        sizeBytes: 8,
      })
      .mockRejectedValueOnce(new Error("second upload failed"))
      .mockResolvedValueOnce({ queued: 1, deleted: 0 });

    await expect(createSharedStory({
      id: "story-multi-upload",
      type: "media",
      content: "",
      attachments: [
        {
          id: "attachment-a",
          kind: "image",
          url: "data:image/png;base64,iVBORw0KGgo=",
          mimeType: "image/png",
          sizeBytes: 8,
          createdAt: 1,
        },
        {
          id: "attachment-b",
          kind: "image",
          url: "data:image/png;base64,iVBORw0KGgo=",
          mimeType: "image/png",
          sizeBytes: 8,
          createdAt: 2,
        },
      ],
    }, "supabase-access-token")).rejects.toThrow("second upload failed");

    expect(mock.request).toHaveBeenCalledTimes(3);
    expect(mock.request).toHaveBeenNthCalledWith(3, "/api/stories/media", expect.objectContaining({
      method: "DELETE",
      headers: { Authorization: "Bearer supabase-access-token" },
      body: JSON.stringify({ paths: [path] }),
      retries: 0,
    }));
    // The publication POST never starts when an upload in the loop fails.
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("rejects empty and over-limit payloads before starting any media upload", async () => {
    await expect(createSharedStory({
      id: "empty-story",
      type: "note",
      content: "   ",
      attachments: [],
    }, "supabase-access-token")).rejects.toThrow("A Story needs text or at least one attachment.");
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.post).not.toHaveBeenCalled();

    const tooMany = Array.from({ length: 11 }, (_, index) => ({
      id: `attachment-${index}`,
      kind: "text" as const,
      url: "",
      html: `text ${index}`,
      createdAt: index + 1,
    }));
    await expect(createSharedStory({
      id: "too-many-story",
      type: "note",
      content: "Too many attachments",
      attachments: tooMany,
    }, "supabase-access-token")).rejects.toThrow("at most 10 attachments");
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("does not create a Story when upload fails and sends view marks with the caller token", async () => {
    mock.request.mockRejectedValue(new Error("upload failed"));
    await expect(createSharedStory({
      id: "story-2", type: "note", attachments: [{
        id: "attachment-2", kind: "image", url: "data:image/png;base64,iVBORw0KGgo=",
        mimeType: "image/png", sizeBytes: 8, createdAt: 1,
      }],
    }, "supabase-access-token")).rejects.toThrow("upload failed");
    expect(mock.post).not.toHaveBeenCalled();

    mock.post.mockResolvedValue({ storyId: "story-1", viewed: true });
    await expect(markSharedStoryViewed("story-1", "supabase-access-token")).resolves.toBeUndefined();
    expect(mock.post).toHaveBeenCalledWith(
      "/api/stories/story-1/view",
      {},
      expect.objectContaining({ headers: { Authorization: "Bearer supabase-access-token" } }),
    );
  });
});
