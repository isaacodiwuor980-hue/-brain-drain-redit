/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeStorage } from "./safe-storage";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("safe storage strict operations", () => {
  it("reads and writes when storage is available", () => {
    safeStorage.setItemStrict("report", "saved");
    expect(safeStorage.getItemStrict("report")).toBe("saved");
  });

  it("reports a failed strict write instead of silently succeeding", () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(() => safeStorage.setItemStrict("report", "saved")).toThrow(/blocked/i);
  });

  it("reports a failed strict read instead of treating it as missing data", () => {
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(() => safeStorage.getItemStrict("report")).toThrow(/blocked/i);
    expect(safeStorage.getItem("report")).toBeNull();
  });
});
