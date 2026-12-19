import { describe, expect, it } from "vitest";
import {
  createBrainList,
  deleteBrainList,
  listsContaining,
  loadBrainLists,
  toggleBrainInList,
} from "../lib/brain-lists";

const mem = () => {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
};

describe("brain lists (restored, real local behavior)", () => {
  it("creates, lists, and de-duplicates list names", () => {
    const s = mem();
    expect(createBrainList("u1", "Reading", s)).toHaveLength(1);
    expect(createBrainList("u1", "Projects", s)).toHaveLength(2);
    expect(() => createBrainList("u1", "reading", s)).toThrow("already exists");
    expect(() => createBrainList("u1", "   ", s)).toThrow("needs a name");
  });

  it("toggles a brain membership idempotently", () => {
    const s = mem();
    let lists = createBrainList("u1", "Reading", s);
    lists = toggleBrainInList("u1", lists[0].id, "brain-1", s);
    expect(lists[0].brainIds).toEqual(["brain-1"]);
    lists = toggleBrainInList("u1", lists[0].id, "brain-1", s);
    expect(lists[0].brainIds).toEqual([]);
  });

  it("scopes lists per owner and survives reload", () => {
    const s = mem();
    createBrainList("u1", "Mine", s);
    expect(loadBrainLists("u2", s)).toHaveLength(0);
    expect(loadBrainLists("u1", s)).toHaveLength(1);
  });

  it("deletes lists and reports membership", () => {
    const s = mem();
    const listsA = createBrainList("u1", "A", s);
    createBrainList("u1", "B", s);
    let lists = toggleBrainInList("u1", listsA[0].id, "brain-9", s);
    expect(listsContaining(lists, "brain-9")).toEqual([listsA[0].id]);
    lists = deleteBrainList("u1", listsA[0].id, s);
    expect(lists).toHaveLength(1);
    expect(listsContaining(lists, "brain-9")).toEqual([]);
  });

  it("ignores corrupt storage payloads instead of crashing", () => {
    const s = { getItem: () => "{not json", setItem: () => {} };
    expect(loadBrainLists("u1", s)).toEqual([]);
  });
});
