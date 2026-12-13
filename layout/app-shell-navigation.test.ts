import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("primary application navigation", () => {
  const source = readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8");

  it("promotes Discover and Circles to the four primary destinations", () => {
    expect(source).toContain('{ href: "/search", icon: Search, label: "Discover" }');
    expect(source).toContain('{ href: "/community", icon: Users, label: "Circles" }');
    expect(source).toContain('{ href: "/library", icon: Library, label: "Brains" }');
  });

  it("keeps communication and activity in secondary navigation", () => {
    expect(source).toContain('{ href: "/messages", icon: MessageSquare, label: "Messages" }');
    expect(source).toContain('{ href: "/notifications", icon: Bell, label: "Notifications" }');
  });

  it("does not expose obsolete Topics or Pathways navigation entries", () => {
    expect(source).not.toContain('{ href: "/topics", icon: Hash, label: "Topics" }');
    expect(source).not.toContain('{ href: "/missions", icon: Rocket, label: "Pathways" }');
  });
});
