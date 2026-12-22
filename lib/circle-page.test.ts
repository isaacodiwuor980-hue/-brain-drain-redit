import { describe, expect, it } from "vitest";
import type { Community } from "@/lib/types";
import {
  CIRCLE_DISCUSSION_EMPTY,
  CIRCLE_LOCAL_PEOPLE_NOTICE,
  CIRCLE_PAGE_TABS,
  CIRCLE_PAGE_UNAVAILABLE,
  CIRCLE_SHARED_PEOPLE_NOTICE,
  circleAboutRows,
  circleFilesUnavailable,
  circlePeopleFallback,
} from "./circle-page";

/**
 * Pure contracts for the Circle page. The page itself is layout; everything it
 * claims about tabs, people and missing features is decided here and tested.
 */

const baseCommunity: Community = {
  id: "circle-1",
  name: "HIV functional cure",
  description: "Reading group.",
  memberCount: 1,
  privacy: "restricted",
  tags: ["ai"],
};

describe("Circle page tabs", () => {
  it("keeps the reference order and ends with the honest gap", () => {
    expect(CIRCLE_PAGE_TABS.map((tab) => tab.id)).toEqual([
      "discussion",
      "events",
      "people",
      "about",
      "files",
    ]);
    expect(CIRCLE_PAGE_TABS.map((tab) => tab.label)).toEqual([
      "Discussion",
      "Events",
      "People",
      "About",
      "Files",
    ]);
  });

  it("names the Files gap with a reason, never an empty folder", () => {
    const gap = circleFilesUnavailable();
    expect(gap.label).toBe("Files");
    expect(gap.reason).toContain("no file store");
    expect(CIRCLE_PAGE_UNAVAILABLE.map((item) => item.label)).toEqual([
      "Files",
      "Photos",
      "Activity log",
    ]);
    for (const item of CIRCLE_PAGE_UNAVAILABLE) {
      expect(item.reason.length).toBeGreaterThan(20);
    }
  });
});

describe("Circle people list", () => {
  it("trims, de-duplicates case-insensitively and keeps stored order", () => {
    expect(
      circlePeopleFallback([" Ada M. ", "ada m.", "", "Isaac Aura", "  "]).map(
        (person) => person.name,
      ),
    ).toEqual(["Ada M.", "Isaac Aura"]);
  });

  it("builds initials without inventing a role", () => {
    const [person] = circlePeopleFallback(["Isaac Aura"]);
    expect(person.initials).toBe("IA");
    expect(Object.keys(person).sort()).toEqual(["initials", "name"]);
    expect(circlePeopleFallback(undefined)).toEqual([]);
  });

  it("states the device-only limit and the shared-Circle rule", () => {
    expect(CIRCLE_LOCAL_PEOPLE_NOTICE).toContain("on this device only");
    expect(CIRCLE_LOCAL_PEOPLE_NOTICE).toContain(
      "Roles are stored only when shared Circles are enabled",
    );
    expect(CIRCLE_SHARED_PEOPLE_NOTICE).toContain("Pending requests stay in Admin tools");
    expect(CIRCLE_DISCUSSION_EMPTY).toContain("not visible to other members");
  });
});

describe("Circle about rows", () => {
  it("always leads with privacy and members, singular where correct", () => {
    const rows = circleAboutRows(baseCommunity);
    expect(rows[0]).toEqual({ label: "Privacy", value: "Approval required" });
    expect(rows[1]).toEqual({ label: "Members", value: "1 member" });
  });

  it("adds only the optional fields that are actually stored", () => {
    const rows = circleAboutRows({
      ...baseCommunity,
      memberCount: 12,
      category: "Health",
      language: "en",
      location: "Nairobi",
      createdBy: "isaac",
    });
    expect(rows.map((row) => row.label)).toEqual([
      "Privacy",
      "Members",
      "Category",
      "Language",
      "Location",
      "Created by",
    ]);
    expect(rows[1].value).toBe("12 members");
  });

  it("skips blank optional fields instead of rendering empty rows", () => {
    const rows = circleAboutRows({
      ...baseCommunity,
      category: "   ",
      language: "",
      location: "  ",
      createdBy: "",
    });
    expect(rows.map((row) => row.label)).toEqual(["Privacy", "Members"]);
  });

  it("returns nothing when there is no Circle", () => {
    expect(circleAboutRows(undefined)).toEqual([]);
  });
});
