import { describe, expect, it } from "vitest";
import type { UserProfile } from "./types";
import {
  PROFILE_PATCH_KEYS,
  audienceFor,
  buildProfilePatch,
  isEmptyProfilePatch,
  parseList,
  validateProfileDraft,
} from "./profile-patch";
import { ProfilePatchSchema } from "../api-server/src/routes/me";

const profile: UserProfile = {
  id: "00000000-0000-4000-8000-000000000001",
  username: "isaac",
  displayName: "Isaac Aura",
  bio: "Daily laughs and raw truths.",
  followerCount: 12,
  followingCount: 3,
  bookmarkedPostIds: ["post-1"],
  coverUrl: "https://cdn.example.com/cover.png",
  personalDetails: {
    location: "Nairobi",
    birthday: "2005-05-05",
    visibility: { phone: "only_me" },
  },
  family: { relationship: "In an open relationship" },
  tags: { pets: ["Dog"] },
};

describe("profile patch sanitizer", () => {
  it("drops local-only fields that the strict API schema rejects", () => {
    const patch = buildProfilePatch(profile);
    expect(patch).not.toHaveProperty("id");
    expect(patch).not.toHaveProperty("followerCount");
    expect(patch).not.toHaveProperty("followingCount");
    expect(patch).not.toHaveProperty("bookmarkedPostIds");
    for (const key of Object.keys(patch)) {
      expect(PROFILE_PATCH_KEYS).toContain(key);
    }
  });

  it("only emits keys the server schema actually accepts", () => {
    const minimal: Record<string, unknown> = {
      username: "abc",
      displayName: "A",
      bio: "",
      isDiscoverable: true,
      avatarUrl: "https://cdn.example.com/a.png",
      coverUrl: "https://cdn.example.com/b.png",
      category: "Creator",
      pinnedDetails: "",
      personalDetails: { location: "Nairobi" },
      family: { spouse: "Someone" },
      tags: { pets: [] },
      offersTags: ["math_tutoring"],
      needsTags: ["math_help"],
      accessibilityTags: ["daytime_only"],
    };
    for (const key of PROFILE_PATCH_KEYS) {
      const parsed = ProfilePatchSchema.safeParse({ [key]: minimal[key] });
      expect(parsed.success, `${key} should be accepted by ProfilePatchSchema`).toBe(true);
    }
    expect(ProfilePatchSchema.safeParse({ bookmarkedPostIds: [] }).success).toBe(false);
  });

  it("normalises blank values that would otherwise 400", () => {
    const patch = buildProfilePatch({
      displayName: "Isaac",
      avatarUrl: "",
      coverUrl: "",
      category: "" as UserProfile["category"],
      personalDetails: { phone: "12" },
    });
    expect(patch.avatarUrl).toBeNull();
    expect(patch.coverUrl).toBeNull();
    expect(patch.category).toBeNull();
    expect(patch.personalDetails).not.toHaveProperty("phone");
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("keeps new edit-profile sections inside personal_details", () => {
    const patch = buildProfilePatch({
      personalDetails: {
        hobbies: ["Chess", " "],
        places: ["Nairobi"],
        work: [{ title: "Engineer", company: "Acme", years: "2024" }, { title: "  " }],
        education: [{ school: "University" }, { school: "" }],
        interests: { music: ["Benga"], tvShows: [] },
        visibility: { phone: "only_me", work: "only_me", bogus: "public" } as never,
      },
    });
    const details = patch.personalDetails as NonNullable<UserProfile["personalDetails"]>;
    expect(details.hobbies).toEqual(["Chess"]);
    expect(details.work).toEqual([{ title: "Engineer", company: "Acme", years: "2024" }]);
    expect(details.education).toEqual([{ school: "University" }]);
    expect(details.visibility).toEqual({ phone: "only_me", work: "only_me" });
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("drops invalid URLs instead of failing the whole save", () => {
    const patch = buildProfilePatch({
      personalDetails: {
        websiteLinks: ["https://good.example", "not a url"],
        socialLinks: ["https://social.example"],
      },
    });
    expect(patch.personalDetails?.websiteLinks).toEqual(["https://good.example"]);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("reports empty patches", () => {
    expect(isEmptyProfilePatch(buildProfilePatch({}))).toBe(true);
    expect(isEmptyProfilePatch(buildProfilePatch({ bio: "hi" }))).toBe(false);
  });

  it("normalizes mutual-match tags to the exact form the matcher compares", () => {
    const patch = buildProfilePatch({
      offersTags: ["Math Tutoring", "math tutoring", "Farming"],
      needsTags: ["  Wholesale Buyer! "],
      accessibilityTags: ["DAYTIME_ONLY", "!!!"],
    });
    expect(patch.offersTags).toEqual(["math_tutoring", "farming"]);
    expect(patch.needsTags).toEqual(["wholesale_buyer"]);
    expect(patch.accessibilityTags).toEqual(["daytime_only"]);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("passes an empty tag list through so clearing the field saves", () => {
    const patch = buildProfilePatch({ offersTags: [] });
    expect(patch.offersTags).toEqual([]);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });
});

describe("draft validation", () => {
  it("flags an empty display name", () => {
    expect(validateProfileDraft({ displayName: "  " })).toContain("Display name is required.");
  });

  it("flags over-long bios and bad URLs", () => {
    const issues = validateProfileDraft({
      displayName: "Isaac",
      bio: "x".repeat(251),
      personalDetails: { websiteLinks: ["nope"] },
    });
    expect(issues.some((issue) => issue.includes("250"))).toBe(true);
    expect(issues.some((issue) => issue.includes("Website links"))).toBe(true);
  });

  it("accepts a clean draft", () => {
    expect(
      validateProfileDraft({
        displayName: "Isaac",
        bio: "Short",
        personalDetails: { websiteLinks: ["https://example.com"], phone: "+254101194573" },
      }),
    ).toEqual([]);
  });
});

describe("audiences", () => {
  it("defaults to public and honours only-me", () => {
    expect(audienceFor(profile, "phone")).toBe("only_me");
    expect(audienceFor(profile, "location")).toBe("public");
    expect(audienceFor(null, "phone")).toBe("public");
  });

  it("only knows the two values this product can enforce", () => {
    // No friends graph exists, so a "friends" audience would be a promise the
    // app cannot keep. Storage plus the API accept exactly these two values.
    const patch = buildProfilePatch({
      personalDetails: { visibility: { phone: "public", work: "only_me" } },
    });
    expect(Object.values(patch.personalDetails?.visibility ?? {})).toEqual(
      expect.arrayContaining(["public", "only_me"]),
    );
    expect(
      ProfilePatchSchema.safeParse({ personalDetails: { visibility: { phone: "friends" } } })
        .success,
    ).toBe(false);
  });
});

describe("list parsing", () => {
  it("trims, drops empties, caps length and count", () => {
    expect(parseList(" a, b ,, c ", 20, 10)).toEqual(["a", "b", "c"]);
    expect(parseList("one,two", 1, 10)).toEqual(["one"]);
    expect(parseList("x".repeat(50), 20, 5)).toEqual(["xxxxx"]);
  });
});
