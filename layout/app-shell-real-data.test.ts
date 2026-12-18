import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Discover rail previously rendered hard-coded sample data ("Suggested
 * Networks" with @alice_dev/@bob_builder/@physics_fan and "Active
 * Contributors" with Sarah Connor/John Smith/Emma Watson and fake online
 * dots) as if it were live. It must now read the active account's own data
 * and never invent people or Brains.
 */
describe("Discover rail uses real account data", () => {
  const source = readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8");

  it("removes the fabricated network and contributor examples", () => {
    for (const fake of [
      "Suggested Networks",
      "Active Contributors",
      "Advanced TypeScript",
      "@alice_dev",
      "Node.js Microservices",
      "@bob_builder",
      "Quantum Computing",
      "@physics_fan",
      "Sarah Connor",
      "John Smith",
      "Emma Watson",
      "AI Researcher",
      "Frontend Lead",
      "Data Scientist",
    ]) {
      expect(source, fake).not.toContain(fake);
    }
  });

  it("reads the active account's Circles and Following list", () => {
    expect(source).toContain("useCommunities()");
    expect(source).toContain("useFollowingUsers()");
    expect(source).toContain("myCircles");
    expect(source).toContain("followedPeople");
  });

  it("keeps the Explore Circles destination", () => {
    expect(source).toContain("Explore Circles");
    expect(source).toContain('onClick={() => navigate("/community")}');
  });

  it("links people discovery to the reachable People search tab", () => {
    expect(source).toContain("/search?tab=people");
  });

  it("states the paused state instead of showing fake availability", () => {
    expect(source).toContain("Following is paused on this deployment.");
    expect(source).toContain("You have not joined a Circle on this account yet.");
  });
});
