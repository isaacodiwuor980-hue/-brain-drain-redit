import { afterEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api-client", () => ({ api: apiMock }));

import { createStory, listPublicStories } from "./stories";

afterEach(() => vi.clearAllMocks());

describe("Firebase Stories API client", () => {
  it("loads public stories without reusing stale browser cache", async () => {
    apiMock.get.mockResolvedValue({ stories: [], source: "firebase" });
    await listPublicStories();
    expect(apiMock.get).toHaveBeenCalledWith("/api/stories", expect.objectContaining({ cache: "no-store", retries: 0 }));
    expect(apiMock.get.mock.calls[0][1].headers).toBeUndefined();
  });

  it("attaches the verified Firebase session when available", async () => {
    apiMock.get.mockResolvedValue({ stories: [], source: "firebase" });
    await listPublicStories("firebase-token");
    expect(apiMock.get.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer firebase-token" });
  });

  it("publishes a Story using the authenticated token", async () => {
    apiMock.post.mockResolvedValue({ story: { id: "story-1", deliveryState: "shared" } });
    await createStory({ id: "story-1", type: "note", content: "Hello", attachments: [] }, "firebase-token");
    expect(apiMock.post).toHaveBeenCalledWith(
      "/api/stories",
      { id: "story-1", type: "note", content: "Hello", attachments: [] },
      { headers: { Authorization: "Bearer firebase-token" } },
    );
  });
});
