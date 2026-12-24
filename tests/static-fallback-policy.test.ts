import { describe, expect, it } from "vitest";
import { isMissingAssetRequest } from "../lib/static-fallback-policy";

describe("missing static assets 404 instead of the HTML shell", () => {
  it("classifies hashed-asset paths as assets", () => {
    expect(isMissingAssetRequest("/assets/index-Bx1234abcd.js")).toBe(true);
    expect(isMissingAssetRequest("/assets/styles-CDEFGH5678.css")).toBe(true);
    expect(isMissingAssetRequest("/assets")).toBe(true);
  });

  it("classifies root-level static files as assets", () => {
    expect(isMissingAssetRequest("/sw-killer.js")).toBe(true);
    expect(isMissingAssetRequest("/favicon.svg")).toBe(true);
    expect(isMissingAssetRequest("/manifest.webmanifest")).toBe(true);
    expect(isMissingAssetRequest("/robots.txt")).toBe(true);
  });

  it("keeps SPA routes shell-eligible", () => {
    expect(isMissingAssetRequest("/")).toBe(false);
    expect(isMissingAssetRequest("/search")).toBe(false);
    expect(isMissingAssetRequest("/topics/abc123")).toBe(false);
    expect(isMissingAssetRequest("/onboarding/welcome")).toBe(false);
    // Multi-segment dotfiles (TWA verification) stay SPA-eligible when missing.
    expect(isMissingAssetRequest("/.well-known/assetlinks.json")).toBe(false);
  });
});
