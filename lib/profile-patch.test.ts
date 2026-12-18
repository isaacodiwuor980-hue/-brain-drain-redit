import { describe, expect, it } from "vitest";
import type { UserProfile } from "./types";
import {
  PROFILE_BIO_MAX,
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

  it("strips unknown keys inside work and education rows instead of failing the whole save", () => {
    // Regression: the schema is `.strict()`, so one stray nested key used to
    // fail the entire profile PATCH — the user lost every other edit too.
    const patch = buildProfilePatch({
      personalDetails: {
        work: [
          { title: "Engineer", company: "Acme", years: "2024", salary: "1" } as never,
          { title: "  " } as never,
        ],
        education: [
          { school: "University", year: "2023", gpa: "4.0" } as never,
          { school: "" } as never,
        ],
      },
    });
    expect(patch.personalDetails?.work).toEqual([
      { title: "Engineer", company: "Acme", years: "2024" },
    ]);
    expect(patch.personalDetails?.education).toEqual([{ school: "University", year: "2023" }]);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("drops audiences outside public/only-me and keeps the closed vocabulary", () => {
    const patch = buildProfilePatch({
      personalDetails: {
        visibility: { gender: "friends", location: "only_me", phone: "everyone" } as never,
      },
    });
    expect(patch.personalDetails?.visibility).toEqual({ location: "only_me" });
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("caps scalar fields to the schema limits so the editor cannot produce a 400", () => {
    const patch = buildProfilePatch({
      personalDetails: {
        gender: "x".repeat(60),
        location: "y".repeat(300),
        birthday: "z".repeat(80),
        phone: "1".repeat(60),
      },
    });
    const details = patch.personalDetails as NonNullable<UserProfile["personalDetails"]>;
    expect(details.gender).toHaveLength(40);
    expect(details.location).toHaveLength(160);
    expect(details.birthday).toHaveLength(40);
    expect(details.phone).toHaveLength(32);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("caps an over-long bio to the shared limit instead of letting the PATCH 400", () => {
    const patch = buildProfilePatch({ bio: "x".repeat(PROFILE_BIO_MAX + 40) });
    expect((patch.bio as string).length).toBe(PROFILE_BIO_MAX);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("caps websiteLinks at the schema limit instead of 400-ing the save", () => {
    const websiteLinks = Array.from({ length: 15 }, (_, i) => `https://example.com/${i}`);
    const patch = buildProfilePatch({ personalDetails: { websiteLinks } });
    expect(patch.personalDetails?.websiteLinks).toHaveLength(10);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("drops non-HTTP(S) links before they reach the strict API schema", () => {
    const patch = buildProfilePatch({
      personalDetails: { websiteLinks: ["javascript:alert(1)", "https://ok.example"], socialLinks: ["data:text/html,x"] },
    });
    expect(patch.personalDetails?.websiteLinks).toEqual(["https://ok.example"]);
    expect(patch.personalDetails?.socialLinks).toEqual([]);
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("always produces a schema-valid personalDetails document for editor-shaped input", () => {
    const patch = buildProfilePatch({
      displayName: "Isaac",
      bio: "Short",
      personalDetails: {
        location: "Nairobi",
        birthday: "2005-05-05",
        gender: "Male",
        phone: "+254101194573",
        languages: ["English"],
        websiteLinks: ["https://example.com"],
        socialLinks: ["https://social.example"],
        hobbies: ["Chess"],
        places: ["Nairobi"],
        work: [{ title: "Engineer", company: "Acme", years: "2024" }],
        education: [{ school: "University", year: "2023" }],
        interests: { music: ["Benga"], sports: ["Athletics"] },
        visibility: { location: "only_me", gender: "only_me" },
      },
      family: { relationship: "Single", siblings: ["A"] },
      tags: { pets: ["Dog"], instruments: ["Guitar"] },
    });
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

  it("reads the legacy genderVisibility key so an Only-me sign-up is not shown as Public", () => {
    // Accounts created by the old wizard stored the gender audience in a
    // separate key. audienceFor is the one reader every surface uses, so the
    // fallback has to live here — otherwise the edit modal and the profile
    // page both misreport public for a private choice.
    const legacy = {
      ...profile,
      personalDetails: { genderVisibility: "only_me" as const },
    };
    expect(audienceFor(legacy, "gender")).toBe("only_me");
    // The canonical key wins when both exist.
    expect(
      audienceFor(
        { ...profile, personalDetails: { genderVisibility: "only_me", visibility: { gender: "public" } } },
        "gender",
      ),
    ).toBe("public");
    // The fallback applies to gender only — no other field had a legacy key.
    expect(audienceFor(legacy, "phone")).toBe("public");
  });

  it("converges the legacy key into visibility.gender on the next patch", () => {
    const patch = buildProfilePatch({
      personalDetails: { genderVisibility: "only_me", gender: "Female" },
    });
    expect(patch.personalDetails?.visibility).toEqual({ gender: "only_me" });
    expect(patch.personalDetails).not.toHaveProperty("genderVisibility");
  });

  it("accepts the legacy genderVisibility key on the schema for older clients", () => {
    expect(
      ProfilePatchSchema.safeParse({ personalDetails: { genderVisibility: "only_me" } }).success,
    ).toBe(true);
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
