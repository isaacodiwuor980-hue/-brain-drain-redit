import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  clearComposerDraft,
  COMPOSER_DRAFT_KEY,
  draftHasTextContent,
  loadComposerDraft,
  saveComposerDraft,
  type ComposerDraftFields,
} from "./composer-draft";

function fakeStorage(): {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
  removeItem: (k: string) => void;
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const emptyFields: ComposerDraftFields = {
  postType: "post",
  content: "",
  title: "",
  tags: [],
  tagInput: "",
  details: "",
  audience: "private",
  communityId: "",
  brainId: null,
  question: null,
  editPolicy: "me-only",
  depositType: "none",
  depositFields: {},
  isEventMode: false,
  eventTitle: "",
  eventDate: "",
  eventTime: "",
  eventLocation: "",
};

describe("composer local draft (E3)", () => {
  it("round-trips text fields and records omitted attachment counts", () => {
    const storage = fakeStorage();
    saveComposerDraft(
      { ...emptyFields, content: "hello", title: "t", tags: ["a"] },
      { media: 2, noteAttachments: 1 },
      storage,
      1000,
    );
    const loaded = loadComposerDraft(storage, 2000);
    expect(loaded?.fields.content).toBe("hello");
    expect(loaded?.fields.tags).toEqual(["a"]);
    expect(loaded?.omitted).toEqual({ media: 2, noteAttachments: 1 });
    expect(storage.data.has(COMPOSER_DRAFT_KEY)).toBe(true);
  });

  it("expires drafts after 7 days and clears corrupt payloads", () => {
    const storage = fakeStorage();
    saveComposerDraft(
      { ...emptyFields, content: "x" },
      { media: 0, noteAttachments: 0 },
      storage,
      1000,
    );
    expect(loadComposerDraft(storage, 1000 + 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(storage.data.has(COMPOSER_DRAFT_KEY)).toBe(false);
    storage.setItem(COMPOSER_DRAFT_KEY, "{corrupt");
    expect(loadComposerDraft(storage, 1000)).toBeNull();
  });

  it("clears the draft and detects text content for close-copy honesty", () => {
    const storage = fakeStorage();
    saveComposerDraft(
      { ...emptyFields, content: "x" },
      { media: 0, noteAttachments: 0 },
      storage,
      1000,
    );
    clearComposerDraft(storage);
    expect(loadComposerDraft(storage, 2000)).toBeNull();
    expect(draftHasTextContent(emptyFields)).toBe(false);
    expect(draftHasTextContent({ ...emptyFields, content: "x" })).toBe(true);
    expect(draftHasTextContent({ ...emptyFields, communityId: "c1" })).toBe(true);
  });

  it("wires autosave, resume and publish-clear into the composer (labelled local)", () => {
    const source = readFileSync(new URL("./PostCreator.tsx", import.meta.url), "utf8");
    expect(source).toContain("saveComposerDraft(draftFields");
    expect(source).toContain("loadComposerDraft()");
    expect(source).toContain("clearComposerDraft()");
    expect(source).toContain("Draft saved on this device");
    expect(source).toContain("saved locally on this device");
  });
});
