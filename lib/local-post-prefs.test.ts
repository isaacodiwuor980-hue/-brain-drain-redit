import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HIDDEN_POSTS_CHANGED_EVENT,
  HIDDEN_POSTS_STORAGE_KEY,
  REPORTED_POSTS_STORAGE_KEY,
  hidePostLocally,
  readHiddenPostIds,
  readStringArrayStorage,
  reportPostLocally,
} from "./local-post-prefs";

describe("local-post-prefs", () => {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: mockStorage }));
  });

  it("handles malformed, non-array, and mixed-type JSON safely", () => {
    store.set("k1", "{broken");
    store.set("k2", "{}");
    store.set("k3", "null");
    store.set("k4", JSON.stringify(["ok", 123, null, "", "ok", "two"]));
    expect(readStringArrayStorage("k1")).toEqual([]);
    expect(readStringArrayStorage("k2")).toEqual([]);
    expect(readStringArrayStorage("k3")).toEqual([]);
    expect(readStringArrayStorage("k4")).toEqual(["ok", "two"]);
  });

  it("hides a post, deduplicates, caps length, and dispatches change event", () => {
    const events: string[] = [];
    window.addEventListener(HIDDEN_POSTS_CHANGED_EVENT, () => events.push("changed"));

    expect(hidePostLocally("p1")).toEqual({ ok: true, added: true });
    expect(hidePostLocally("p1")).toEqual({ ok: true, added: false });
    expect([...readHiddenPostIds()]).toEqual(["p1"]);
    expect(events).toEqual(["changed"]);

    store.set(HIDDEN_POSTS_STORAGE_KEY, JSON.stringify(Array.from({ length: 500 }, (_, i) => `old-${i}`)));
    expect(hidePostLocally("new-501")).toEqual({ ok: true, added: true });
    const ids = readStringArrayStorage(HIDDEN_POSTS_STORAGE_KEY);
    expect(ids.length).toBe(500);
    expect(ids.includes("old-0")).toBe(false);
    expect(ids.includes("new-501")).toBe(true);
  });

  it("reports a post once and returns ok=false when storage writes throw", () => {
    expect(reportPostLocally("r1")).toEqual({ ok: true, added: true });
    expect(reportPostLocally("r1")).toEqual({ ok: true, added: false });
    expect(readStringArrayStorage(REPORTED_POSTS_STORAGE_KEY)).toEqual(["r1"]);

    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        localStorage: {
          ...mockStorage,
          setItem() {
            throw new Error("QuotaExceededError");
          },
        },
      }),
    );
    expect(hidePostLocally("blocked-id")).toEqual({ ok: false, added: false });
    expect(reportPostLocally("blocked-id")).toEqual({ ok: false, added: false });
  });
});
