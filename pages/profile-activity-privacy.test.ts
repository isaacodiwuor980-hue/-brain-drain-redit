import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("does not render unowned browser activity or fabricated heatmap data on profiles", () => {
  const source = readFileSync(new URL("./ProfilePage.tsx", import.meta.url), "utf8");
  expect(source).not.toContain("idb.getAll");
  expect(source).not.toContain("LEGACY_USER_ID");
  expect(source).not.toContain("generateContributionData");
  expect(source).not.toContain("<ContributionHeatmap");
  expect(source).toContain("Activity is temporarily unavailable");
  expect(source).toContain("Existing device data has not been deleted");
});

it("does not render invented mentions, favourites or a decorative activity filter", () => {
  const source = readFileSync(new URL("./ProfilePage.tsx", import.meta.url), "utf8");
  // Fabricated sample content that used to fill these tabs.
  expect(source).not.toContain("Cognitive Architecture Base");
  expect(source).not.toContain("Mentions Timeline");
  expect(source).not.toContain("Unstar");
  expect(source).not.toContain("Find a favorite");
  // A filter that filters nothing is the same defect as a dead switch.
  expect(source).not.toContain('Select defaultValue="all"');
  // Each panel now states what is missing and why.
  expect(source).toContain("Mentions are not delivered");
  expect(source).toContain("Favourites are not a separate list");
  expect(source).toContain("Open Saved");
});
