import { describe, expect, it } from "vitest";
import { safeHref } from "./safe-href";

describe("safeHref", () => {
  it("keeps HTTP(S) URLs and upgrades bare hostnames to HTTPS", () => {
    expect(safeHref("https://example.com/path")).toBe("https://example.com/path");
    expect(safeHref("HTTP://example.com")).toBe("HTTP://example.com");
    expect(safeHref("example.com/profile")).toBe("https://example.com/profile");
  });

  it("rejects executable schemes, relative URLs and whitespace/control characters", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,hello")).toBeNull();
    expect(safeHref("ftp://example.com")).toBeNull();
    expect(safeHref("//example.com")).toBeNull();
    expect(safeHref("/profile")).toBeNull();
    expect(safeHref("https://example.com\n.evil")).toBeNull();
    expect(safeHref("")).toBeNull();
  });
});
