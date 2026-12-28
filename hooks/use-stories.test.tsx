/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Story } from "@/lib/types";

const mock = vi.hoisted(() => ({
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  deleteStrict: vi.fn(),
  deleteAll: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  idb: {
    getAllStrict: mock.getAllStrict,
    getStrict: mock.getStrict,
    putStrict: mock.putStrict,
    deleteStrict: mock.deleteStrict,
    deleteAll: mock.deleteAll,
  },
}));

vi.mock("@/lib/api/stories", () => ({
  createSharedStory: vi.fn(),
  deleteSharedStory: vi.fn(),
  listSharedStories: vi.fn(),
  markSharedStoryViewed: vi.fn(),
}));

import { useStories } from "./use-stories";

const NOW = 1_700_000_000_000;
const activeAlice: Story = {
  id: "active-alice",
  userId: "alice",
  authorName: "Alice",
  type: "note",
  content: "Still active",
  createdAt: NOW - 1_000,
  expiresAt: NOW + 60_000,
  isViewed: false,
};
const expiredAlice: Story = {
  id: "expired-alice",
  userId: "alice",
  authorName: "Alice",
  type: "media",
  content: "",
  attachments: [{
    id: "image-alice",
    kind: "image",
    url: "data:image/png;base64,aGVsbG8=",
    mimeType: "image/png",
    sizeBytes: 5,
    createdAt: NOW - 90_000_000,
  }],
  createdAt: NOW - 90_000_000,
  expiresAt: NOW - 1,
};
const expiredBob: Story = {
  id: "expired-bob",
  userId: "bob",
  authorName: "Bob",
  type: "note",
  content: "Expired for another local account",
  createdAt: NOW - 90_000_000,
  expiresAt: NOW,
};

const nearExpiryBob: Story = {
  ...expiredBob,
  id: "near-expiry-bob",
  content: "Still stored for another local account",
  expiresAt: NOW + 25,
};

let result: ReturnType<typeof useStories>;
let storyReferences: Story[][] = [];
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

function Probe({ ownerId }: { ownerId?: string }) {
  const value = useStories(ownerId);
  useEffect(() => {
    result = value;
    storyReferences.push(value.stories);
  }, [value]);
  return null;
}

async function mount(ownerId?: string) {
  await act(async () => {
    root.render(<Probe ownerId={ownerId} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  mock.getAllStrict.mockReset().mockResolvedValue([activeAlice, expiredAlice, expiredBob]);
  mock.getStrict.mockReset();
  mock.putStrict.mockReset();
  mock.deleteAll.mockReset().mockResolvedValue(undefined);
  storyReferences = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("local Story expiry cleanup", () => {
  it("purges only the active owner's expired rows and returns only that owner's live Stories", async () => {
    await mount("alice");

    expect(mock.deleteAll).toHaveBeenCalledOnce();
    expect(mock.deleteAll).toHaveBeenCalledWith("stories", ["expired-alice"]);
    expect(mock.deleteAll).not.toHaveBeenCalledWith("stories", expect.arrayContaining(["expired-bob"]));
    expect(result.stories.map((story) => story.id)).toEqual(["active-alice"]);
    expect(result.stories.some((story) => story.userId === "bob")).toBe(false);
    expect(result.storiesError).toBeNull();
  });

  it("reuses the hidden empty Story list while a new account load is pending", async () => {
    await mount("alice");

    // Keep the next account's IndexedDB read pending so the old owner's
    // state remains present but must stay hidden for every intermediate render.
    mock.getAllStrict.mockImplementationOnce(() => new Promise<Story[]>(() => undefined));
    storyReferences = [];

    await act(async () => {
      root.render(<Probe ownerId="bob" />);
      await Promise.resolve();
    });

    expect(result.stories).toEqual([]);
    expect(storyReferences.length).toBeGreaterThan(1);
    expect(new Set(storyReferences).size).toBe(1);
  });

  it("keeps valid Stories visible when expiry cleanup itself fails", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mock.deleteAll.mockRejectedValueOnce(new Error("IndexedDB quota error"));

    await mount("alice");

    expect(result.stories.map((story) => story.id)).toEqual(["active-alice"]);
    expect(result.storiesError).toBeNull();
    expect(warning).toHaveBeenCalledWith(
      "Could not purge expired local Stories",
      expect.any(Error),
    );
  });

  it("expires and purges a Story while the feed remains open", async () => {
    const nearExpiry = { ...activeAlice, expiresAt: NOW + 25 };
    mock.getAllStrict.mockResolvedValue([nearExpiry]);

    await mount("alice");
    expect(result.stories.map((story) => story.id)).toEqual(["active-alice"]);
    expect(mock.deleteAll).not.toHaveBeenCalled();

    // The expiry timer was calculated against the controlled clock. Restore
    // real time so the scheduled refresh observes that the deadline passed.
    vi.spyOn(Date, "now").mockRestore();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(mock.getAllStrict).toHaveBeenCalledTimes(2);
    expect(mock.deleteAll).toHaveBeenCalledWith("stories", ["active-alice"]);
    expect(result.stories).toEqual([]);
  });

  it("does not schedule deletion or expose another account's Story", async () => {
    mock.getAllStrict.mockResolvedValue([nearExpiryBob]);

    await mount("alice");

    expect(result.stories).toEqual([]);
    expect(mock.deleteAll).not.toHaveBeenCalled();

    vi.spyOn(Date, "now").mockRestore();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(mock.getAllStrict).toHaveBeenCalledTimes(1);
    expect(mock.deleteAll).not.toHaveBeenCalled();
    expect(result.stories).toEqual([]);
  });

  it("does not clean another account's local Story while signed out", async () => {
    mock.getAllStrict.mockResolvedValue([nearExpiryBob]);

    await mount();

    expect(result.stories).toEqual([]);
    expect(mock.deleteAll).not.toHaveBeenCalled();

    vi.spyOn(Date, "now").mockRestore();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(mock.getAllStrict).toHaveBeenCalledTimes(1);
    expect(mock.deleteAll).not.toHaveBeenCalled();
    expect(result.stories).toEqual([]);
  });

  it("does not delete expired records while signed out", async () => {
    await mount();

    expect(mock.deleteAll).not.toHaveBeenCalled();
    expect(result.stories).toEqual([]);
  });

  it("deletes an owned local Story and refuses deleting another account's Story", async () => {
    mock.getAllStrict.mockResolvedValue([activeAlice]);
    mock.deleteStrict.mockResolvedValue(undefined);
    mock.getStrict.mockResolvedValue(nearExpiryBob);

    await mount("alice");
    expect(result.stories.map((s) => s.id)).toEqual(["active-alice"]);

    await act(async () => {
      await result.deleteStory("active-alice");
    });
    expect(mock.deleteStrict).toHaveBeenCalledWith("stories", "active-alice");
    expect(result.stories).toEqual([]);

    await expect(result.deleteStory("near-expiry-bob")).rejects.toThrow(/own Story/i);
    expect(mock.deleteStrict).toHaveBeenCalledTimes(1);
  });
});
