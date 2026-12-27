import { afterEach, describe, expect, it, vi } from "vitest";
import { cloneStorageSnapshot } from "./storage-snapshot";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("storage snapshots", () => {
  it("detaches nested mutable values", () => {
    const input = { tags: ["original"], nested: { value: 1 }, optional: undefined };
    const copy = cloneStorageSnapshot(input);

    copy.tags.push("changed");
    copy.nested.value = 2;

    expect(input.tags).toEqual(["original"]);
    expect(input.nested.value).toBe(1);
    expect(copy).toHaveProperty("optional", undefined);
  });

  it("keeps plain records detached when native structuredClone is unavailable", () => {
    vi.stubGlobal("structuredClone", undefined);
    const input = { tags: ["original"], nested: { value: 1 } };
    const copy = cloneStorageSnapshot(input);

    expect(copy).toEqual(input);
    expect(copy).not.toBe(input);
    expect(copy.nested).not.toBe(input.nested);
    copy.tags.push("changed");
    copy.nested.value = 2;
    expect(input.tags).toEqual(["original"]);
    expect(input.nested.value).toBe(1);
  });

  it("fails closed for non-cloneable values in the fallback", () => {
    vi.stubGlobal("structuredClone", undefined);
    expect(() => cloneStorageSnapshot({ invalid: () => undefined })).toThrow(
      /structured-cloneable/,
    );
  });
});
