import { describe, expect, it } from "vitest";
import { isNavActive } from "./navigation";

describe("isNavActive", () => {
  it("keeps the Circles destination active on a Circle page", () => {
    expect(isNavActive("/community", "/circles/circle-1")).toBe(true);
    expect(isNavActive("/community", "/circles/circle-1?tab=people")).toBe(true);
    expect(isNavActive("/community", "/circles")).toBe(true);
  });

  it("does not activate unrelated destinations", () => {
    expect(isNavActive("/community", "/saved")).toBe(false);
    expect(isNavActive("/saved", "/circles/circle-1")).toBe(false);
    expect(isNavActive("/", "/circles/circle-1")).toBe(false);
  });

  it("still matches nested routes and ignores query strings", () => {
    expect(isNavActive("/profile", "/profile/settings")).toBe(true);
    expect(isNavActive("/profile", "/profile?tab=about")).toBe(true);
    expect(isNavActive("/profile", "/profilex")).toBe(false);
  });
});
