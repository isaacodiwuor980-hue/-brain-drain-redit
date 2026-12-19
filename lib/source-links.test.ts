import { describe, expect, it } from "vitest";
import { countSourceLinks } from "./source-links";

describe("countSourceLinks", () => {
  it("counts only HTTP and HTTPS links", () => {
    expect(countSourceLinks("Read https://example.com and http://example.org/path")).toBe(2);
  });

  it("does not count non-web or executable schemes", () => {
    expect(countSourceLinks("ftp://example.com mailto:user@example.com javascript:alert(1)")).toBe(0);
  });

  it("returns zero for empty content and text without links", () => {
    expect(countSourceLinks("")).toBe(0);
    expect(countSourceLinks("No citations included.")).toBe(0);
  });

  it("ignores malformed URL fragments and handles trailing punctuation cleanly", () => {
    expect(countSourceLinks("See https://example.com, https://example.org).")).toBe(2);
    expect(countSourceLinks("Not a link: https://. or http://!")).toBe(0);
  });
});
