import { describe, expect, it } from "vitest";
import {
  canEditWiki,
  deleteDiscussion,
  deleteIssue,
  deleteWikiPage,
  loadDiscussions,
  loadIssues,
  loadWikiPages,
  saveDiscussion,
  saveIssue,
  saveWikiPage,
  type BrainIssue,
  type DiscussionThread,
  type WikiPage,
} from "../lib/brain-workspace";

function fakeStorage(): {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
  removeItem: (k: string) => void;
} {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe("Brain workspace collections (Wikis/Issues/Discussions)", () => {
  it("round-trips wiki pages per brain and deletes them", () => {
    const s = fakeStorage();
    const page: WikiPage = { id: "p1", title: "Guide", body: "hello", createdAt: 1, updatedAt: 1 };
    saveWikiPage("b1", page, s);
    expect(loadWikiPages("b1", s)).toHaveLength(1);
    expect(loadWikiPages("b2", s)).toHaveLength(0); // scoped per brain
    saveWikiPage("b1", { ...page, body: "updated" }, s);
    expect(loadWikiPages("b1", s)[0].body).toBe("updated");
    deleteWikiPage("b1", "p1", s);
    expect(loadWikiPages("b1", s)).toHaveLength(0);
  });

  it("keeps issue labels to the known set and tracks status", () => {
    const s = fakeStorage();
    const issue: BrainIssue = {
      id: "i1",
      title: "Bug",
      body: "",
      status: "open",
      labels: ["bug", "bogus"],
      createdAt: 1,
      updatedAt: 1,
    };
    saveIssue("b1", issue, s);
    expect(loadIssues("b1", s)[0].labels).toEqual(["bug"]);
    saveIssue("b1", { ...issue, status: "closed" }, s);
    expect(loadIssues("b1", s)[0].status).toBe("closed");
    deleteIssue("b1", "i1", s);
    expect(loadIssues("b1", s)).toHaveLength(0);
  });

  it("appends discussion messages inside a bounded thread", () => {
    const s = fakeStorage();
    const thread: DiscussionThread = {
      id: "t1",
      title: "Design",
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    saveDiscussion(
      "b1",
      { ...thread, messages: [{ id: "m1", author: "me", body: "hi", createdAt: 1 }] },
      s,
    );
    const loaded = loadDiscussions("b1", s);
    expect(loaded[0].messages).toHaveLength(1);
    deleteDiscussion("b1", "t1", s);
    expect(loadDiscussions("b1", s)).toHaveLength(0);
  });

  it("enforces owner-only wiki editing when restricted", () => {
    const brain = { localOwnerId: "owner-1" };
    expect(canEditWiki(brain, null, true)).toBe(false);
    expect(canEditWiki(brain, "owner-1", true)).toBe(true);
    expect(canEditWiki(brain, "other", true)).toBe(false);
    expect(canEditWiki(brain, "other", false)).toBe(true);
    expect(canEditWiki(brain, "other", undefined)).toBe(true);
  });

  it("survives corrupt payloads without throwing", () => {
    const s = fakeStorage();
    s.setItem("mindspool-local-wiki-b1", "{corrupt");
    expect(loadWikiPages("b1", s)).toEqual([]);
  });
});
