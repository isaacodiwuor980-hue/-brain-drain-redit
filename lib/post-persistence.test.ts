import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

import { idb, resetDBConnection } from "./db";
import type { NoteAttachment, Post } from "./types";

/**
 * Publishing contract, end to end on the storage the app actually uses: what the
 * composer hands to the repository must still be there when the feed reads it
 * back. Media URLs, note attachments and the note's reading background are the
 * fields that used to be dropped by shallow copies, so they are asserted
 * explicitly.
 */

const owner = "local-user-a";

const notePost = (over: Partial<Post> = {}): Post => ({
  id: "post-1",
  userId: owner,
  authorName: "Isaac Aura",
  topicId: "general",
  content: "Reading notes from the ward round",
  postType: "note",
  mediaUrls: ["/media/diagram.png", "https://cdn.example.org/scan-1.jpg"],
  noteAttachments: [
    { type: "photo", data: "/media/attach-1.jpg", caption: "Chart" },
    { type: "text", data: "Handwritten summary" },
    { type: "html", data: "<p>Escaped <strong>note</strong></p>" },
  ] as NoteAttachment[],
  noteBackground: "parchment",
  reactions: { upvote: 0, downvote: 0 },
  commentCount: 0,
  createdAt: 1_700_000_000_000,
  ...over,
});

afterEach(() => {
  resetDBConnection();
  vi.unstubAllGlobals();
});

describe("post publishing persists everything the composer wrote", () => {
  it("round-trips media, note attachments and the reading background", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const post = notePost({ localOwnerId: owner });

    await idb.putStrict("posts", post);
    const stored = await idb.getStrict<Post>("posts", post.id);

    expect(stored).toEqual(post);
    expect(stored?.mediaUrls).toEqual(["/media/diagram.png", "https://cdn.example.org/scan-1.jpg"]);
    expect(stored?.noteAttachments).toHaveLength(3);
    expect(stored?.noteAttachments?.[2]).toEqual({
      type: "html",
      data: "<p>Escaped <strong>note</strong></p>",
    });
    expect(stored?.noteBackground).toBe("parchment");
  });

  it("updates an existing post instead of duplicating it", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("posts", notePost({ localOwnerId: owner }));
    await idb.putStrict("posts", notePost({ localOwnerId: owner, content: "Edited after review" }));

    const all = await idb.getAllStrict<Post>("posts");
    expect(all).toHaveLength(1);
    expect(all[0].content).toBe("Edited after review");
  });

  it("keeps a standard post's event and deposit fields intact", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const post = notePost({
      id: "post-2",
      postType: "post",
      noteAttachments: undefined,
      noteBackground: undefined,
      mediaUrls: undefined,
      localOwnerId: owner,
      event: {
        title: "Ward round",
        startsAt: 1_700_000_100_000,
        location: "Ward 4",
      },
      depositType: "decision",
      depositFields: { context: "Night shift" },
      provenance: { author: "Isaac Aura", version: 1, validationStatus: "unverified" },
    });

    await idb.putStrict("posts", post);
    const stored = await idb.getStrict<Post>("posts", "post-2");

    expect(stored?.event).toEqual(post.event);
    expect(stored?.depositFields).toEqual({ context: "Night shift" });
    expect(stored?.provenance?.validationStatus).toBe("unverified");
  });
});
