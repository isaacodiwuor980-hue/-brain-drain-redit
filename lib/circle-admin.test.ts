import { describe, expect, it } from "vitest";
import {
  CURATED_CIRCLE_TAGS,
  MAX_CIRCLE_TAGS,
  canManageCircle,
  UNAVAILABLE_ADMIN_COUNTERS,
  circleAdminTabs,
  circleRole,
  dashboardCounts,
  editableCirclePrivacies,
  labelledMemberGroups,
  rolePresentation,
  validateCirclePrivacy,
  normaliseCircleTags,
  privacyExplanation,
  reviewQueue,
  toggleCircleTag,
  validateCircleDetails,
} from "./circle-admin";
import type { SharedCircleMember } from "./api/communities";

const member = (overrides: Partial<SharedCircleMember>): SharedCircleMember => ({
  username: "m",
  displayName: "Member",
  role: "contributor",
  membershipStatus: "active",
  joinedAt: 0,
  ...overrides,
});

describe("Circle privacy copy", () => {
  it("describes only what the product enforces", () => {
    expect(privacyExplanation("public").label).toBe("Public");
    expect(privacyExplanation("public").joinNote).toContain("immediate");
    expect(privacyExplanation("restricted").label).toBe("Approval required");
    expect(privacyExplanation("restricted").joinNote).toContain("steward or curators");
    expect(privacyExplanation("private").label).toBe("Invite-only");
    expect(privacyExplanation("private").joinNote).toContain("not accepted");
  });

  it("defaults unknown privacy to the public explanation", () => {
    expect(privacyExplanation(undefined).label).toBe("Public");
  });
});

describe("Circle roles", () => {
  it("derives the viewer role the same way the Community page does", () => {
    expect(circleRole({ role: "curator", joinStatus: "member" })).toBe("curator");
    expect(circleRole({ joinStatus: "member" })).toBe("contributor");
    expect(circleRole({ joinStatus: "pending" })).toBeNull();
  });

  it("treats stewards and curators as managers", () => {
    expect(canManageCircle("steward")).toBe(true);
    expect(canManageCircle("curator")).toBe(true);
    expect(canManageCircle("contributor")).toBe(false);
    expect(canManageCircle(null)).toBe(false);
  });
});

describe("Circle admin tabs", () => {
  const ids = (role: "steward" | "curator" | "contributor" | "observer" | null, isShared = false) =>
    circleAdminTabs({ role, isShared }).map((tab) => tab.id);

  it("gives a steward the full group-page tab set, admin tools first", () => {
    expect(ids("steward")).toEqual([
      "info",
      "dashboard",
      "members",
      "settings",
      "tags",
      "badges",
      "features",
    ]);
  });

  it("never shows settings, tags or admin tools to a plain member", () => {
    const memberTabs = ids("contributor");
    expect(memberTabs).toEqual(["info", "members", "badges", "features"]);
    expect(memberTabs).not.toContain("settings");
    expect(memberTabs).not.toContain("tags");
    expect(memberTabs).not.toContain("dashboard");
  });

  it("hides member and admin tools from non-members", () => {
    expect(ids(null)).toEqual(["info", "badges", "features"]);
  });

  it("locks instead of hiding when a manager lacks the specific permission", () => {
    const curator = circleAdminTabs({ role: "curator", isShared: true });
    expect(curator.find((tab) => tab.id === "settings")?.lockedReason).toContain("steward");
    expect(curator.find((tab) => tab.id === "tags")?.lockedReason).toContain("steward");
    expect(curator.find((tab) => tab.id === "members")?.lockedReason).toBeUndefined();
    expect(curator.find((tab) => tab.id === "dashboard")?.lockedReason).toBeUndefined();
  });

  it("lets a steward edit tags on a shared Circle now that the endpoint exists", () => {
    const steward = circleAdminTabs({ role: "steward", isShared: true });
    expect(steward.find((tab) => tab.id === "tags")?.lockedReason).toBeUndefined();
    expect(steward.find((tab) => tab.id === "settings")?.lockedReason).toBeUndefined();
    expect(steward.find((tab) => tab.id === "governance")?.lockedReason).toBeUndefined();
  });

  it.each(["owner", "co_owner"] as const)("allows %s to manage settings without changing membership role", (adminRole) => {
    const tabs = circleAdminTabs({ role: "contributor", isShared: true, hasAdminAccess: true, adminRole });
    expect(tabs.find((tab) => tab.id === "settings")?.lockedReason).toBeUndefined();
    expect(tabs.find((tab) => tab.id === "tags")?.lockedReason).toBeUndefined();
    expect(tabs.map((tab) => tab.id)).toContain("governance");
  });

  it("exposes governance to an assigned admin even when their membership role is not manager", () => {
    const admin = circleAdminTabs({ role: "contributor", isShared: true, hasAdminAccess: true });
    expect(admin.map((tab) => tab.id)).toContain("governance");
    expect(admin.find((tab) => tab.id === "settings")).toBeUndefined();
    expect(admin.find((tab) => tab.id === "dashboard")).toBeUndefined();
  });

  it("says the member directory is unreachable locally rather than inventing people", () => {
    const steward = circleAdminTabs({ role: "steward", isShared: false });
    expect(steward.find((tab) => tab.id === "members")?.lockedReason).toContain(
      "Shared Circles are disabled in this build",
    );
    // Admin tools stay open: counts render as unavailable instead of numbers.
    expect(steward.find((tab) => tab.id === "dashboard")?.lockedReason).toBeUndefined();
  });
});

describe("curated Circle tags", () => {
  it("rejects tags outside the taxonomy", () => {
    const result = toggleCircleTag([], "not-a-real-tag");
    expect(result.tags).toEqual([]);
    expect(result.error).toContain("curated list");
  });

  it("adds and removes a curated tag", () => {
    expect(toggleCircleTag([], "coding").tags).toEqual(["coding"]);
    expect(toggleCircleTag(["coding"], "coding").tags).toEqual([]);
  });

  it(`caps a Circle at ${MAX_CIRCLE_TAGS} tags`, () => {
    const result = toggleCircleTag(["coding", "research"], "art");
    expect(result.tags).toEqual(["coding", "research"]);
    expect(result.error).toContain(String(MAX_CIRCLE_TAGS));
  });

  it("sanitises stored values: curated only, deduped, capped", () => {
    expect(normaliseCircleTags(["  Coding ", "coding", "not-real", "art", "music"])).toEqual([
      "coding",
      "art",
    ]);
    expect(normaliseCircleTags(undefined)).toEqual([]);
    expect(normaliseCircleTags(["ai"])).toEqual(["ai"]);
  });

  it("ships a curated list without duplicates", () => {
    expect(new Set(CURATED_CIRCLE_TAGS).size).toBe(CURATED_CIRCLE_TAGS.length);
    expect(CURATED_CIRCLE_TAGS.length).toBeGreaterThan(10);
  });
});

describe("member labels", () => {
  it("labels every role with the vocabulary this product uses", () => {
    expect(rolePresentation("steward").label).toBe("Steward");
    expect(rolePresentation("curator").label).toBe("Curator");
    expect(rolePresentation("contributor").label).toBe("Contributor");
    expect(rolePresentation("observer").label).toBe("Observer");
    expect(rolePresentation(undefined).label).toBe("Member");
  });

  it("states the capability behind each label so authority is never implied", () => {
    expect(rolePresentation("steward").capability).toContain("settings");
    expect(rolePresentation("curator").capability).toContain("approve");
    expect(rolePresentation("contributor").capability).toContain("post");
    expect(rolePresentation("observer").capability).toContain("Read-only");
    for (const role of ["steward", "curator", "contributor", "observer"] as const) {
      expect(rolePresentation(role).chipClass.length).toBeGreaterThan(0);
    }
  });

  it("groups active members by role, highest authority first", () => {
    const groups = labelledMemberGroups([
      member({ username: "o", role: "observer" }),
      member({ username: "s", role: "steward" }),
      member({ username: "c", role: "curator" }),
      member({ username: "p", membershipStatus: "pending", role: "contributor" }),
      member({ username: "x", role: "contributor" }),
    ]);
    expect(groups.map((group) => group.role)).toEqual([
      "steward",
      "curator",
      "contributor",
      "observer",
    ]);
    expect(groups.flatMap((group) => group.members.map((entry) => entry.username))).toEqual([
      "s",
      "c",
      "x",
      "o",
    ]);
    // Pending requests belong to the review queue, not the member list.
    expect(groups.flatMap((group) => group.members.map((entry) => entry.username))).not.toContain(
      "p",
    );
  });

  it("counts members and pending requests for the dashboard", () => {
    const counts = dashboardCounts([
      member({ username: "s", role: "steward" }),
      member({ username: "c", role: "curator" }),
      member({ username: "x" }),
      member({ username: "o", role: "observer" }),
      member({ username: "p1", membershipStatus: "pending" }),
      member({ username: "p2", membershipStatus: "pending" }),
    ]);
    expect(counts).toEqual({
      members: 4,
      pending: 2,
      stewards: 1,
      curators: 1,
      contributors: 1,
      observers: 1,
    });
    expect(dashboardCounts([]).members).toBe(0);
  });

  it("lists the dashboard counters this product cannot know, with reasons", () => {
    expect(UNAVAILABLE_ADMIN_COUNTERS.length).toBeGreaterThanOrEqual(3);
    for (const counter of UNAVAILABLE_ADMIN_COUNTERS) {
      expect(counter.label.length).toBeGreaterThan(0);
      expect(counter.reason.length).toBeGreaterThan(15);
    }
    const labels = UNAVAILABLE_ADMIN_COUNTERS.map((counter) => counter.label);
    expect(labels).toContain("Reported content");
    expect(labels).toContain("Potential spam");
  });
});

describe("who can join", () => {
  it("offers only the two values the server can store", () => {
    expect(editableCirclePrivacies().map((option) => option.value)).toEqual([
      "public",
      "restricted",
    ]);
    expect(editableCirclePrivacies().map((option) => option.label)).toEqual([
      "Public",
      "Approval required",
    ]);
    expect(editableCirclePrivacies().every((option) => option.detail.length > 20)).toBe(true);
  });

  it("refuses invite-only with a reason instead of a dead option", () => {
    expect(validateCirclePrivacy("public")).toEqual([]);
    expect(validateCirclePrivacy("restricted")).toEqual([]);
    expect(validateCirclePrivacy("private")[0]).toContain("invitation workflow");
    expect(validateCirclePrivacy("friends")[0]).toContain("Public or Approval required");
  });
});

describe("Circle details validation", () => {
  it("requires a real name and a bounded description", () => {
    expect(validateCircleDetails({ name: "ab", description: "" })).toContain(
      "Circle name must be at least 3 characters.",
    );
    expect(validateCircleDetails({ name: "Circle", description: "x".repeat(601) })).toContain(
      "Description must be 600 characters or fewer.",
    );
    expect(validateCircleDetails({ name: "Circle", description: "Fine" })).toEqual([]);
  });
});

describe("review queue", () => {
  it("splits pending requests from active members", () => {
    const queue = reviewQueue([
      member({ username: "a", membershipStatus: "pending" }),
      member({ username: "b" }),
      member({ username: "c", membershipStatus: "pending" }),
    ]);
    expect(queue.pending.map((entry) => entry.username)).toEqual(["a", "c"]);
    expect(queue.active.map((entry) => entry.username)).toEqual(["b"]);
    expect(reviewQueue([]).pending).toEqual([]);
  });
});
