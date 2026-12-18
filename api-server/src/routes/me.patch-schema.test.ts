import { describe, expect, it } from "vitest";
import { ProfilePatchSchema } from "./me";
import { PROFILE_BIO_MAX } from "../../../lib/profile-patch";

/**
 * The wizard writes birthday / gender audience / phone into
 * `personal_details`, which is jsonb. These cases pin the API contract that
 * makes that possible without a database migration, and pin the strictness we
 * rely on everywhere else (unknown keys must still be rejected).
 */
describe("PATCH /api/me/profile schema", () => {
  it("accepts wizard-collected personal details", () => {
    const parsed = ProfilePatchSchema.safeParse({
      displayName: "Isaac Aura",
      personalDetails: {
        birthday: "2005-05-05",
        gender: "Male",
        genderVisibility: "only_me",
        phone: "+254101194573",
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts the public gender audience", () => {
    expect(
      ProfilePatchSchema.safeParse({ personalDetails: { genderVisibility: "public" } }).success,
    ).toBe(true);
  });

  it("rejects an audience vocabulary we cannot enforce", () => {
    for (const value of ["friends", "everyone", ""]) {
      const parsed = ProfilePatchSchema.safeParse({ personalDetails: { genderVisibility: value } });
      expect(parsed.success).toBe(false);
    }
  });

  it("rejects phone numbers that are too short to be real", () => {
    expect(ProfilePatchSchema.safeParse({ personalDetails: { phone: "123" } }).success).toBe(false);
  });

  it("accepts the Phase 3 edit-profile sections", () => {
    const parsed = ProfilePatchSchema.safeParse({
      personalDetails: {
        work: [{ title: "Engineer", company: "Acme", years: "2024" }],
        education: [{ school: "University", year: "2023" }],
        hobbies: ["chess"],
        places: ["Nairobi"],
        interests: { music: ["Benga"], sports: ["Athletics"] },
        visibility: { phone: "only_me", work: "public" },
      },
      family: { relationship: "Single" },
    });
    expect(parsed.success).toBe(true);
  });

  it("still rejects unknown personal detail keys", () => {
    expect(ProfilePatchSchema.safeParse({ personalDetails: { nickname: "Izzy" } }).success).toBe(
      false,
    );
    expect(
      ProfilePatchSchema.safeParse({ personalDetails: { work: [{ title: "Dev", salary: "1" }] } })
        .success,
    ).toBe(false);
    expect(
      ProfilePatchSchema.safeParse({ personalDetails: { visibility: { aura: "public" } } }).success,
    ).toBe(false);
  });

  it("still rejects fields outside the profile contract", () => {
    // Bookmarks are device-scoped today; this is the assertion that documents
    // why PostCard's whole-profile PATCH cannot succeed for saved posts.
    for (const body of [
      { bookmarkedPostIds: ["post-1"] },
      { id: "00000000-0000-4000-8000-000000000001" },
      { followerCount: 10 },
    ]) {
      expect(ProfilePatchSchema.safeParse(body).success).toBe(false);
    }
  });

  it("requires at least one field", () => {
    expect(ProfilePatchSchema.safeParse({}).success).toBe(false);
  });

  it("rejects non-HTTP(S) profile links (F8: javascript:, data:, ftp:)", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>1</script>", "ftp://x.test/a", "vbscript:msgbox(1)", "mailto:a@b.test", "//evil.test", "example.com/me"]) {
      expect(ProfilePatchSchema.safeParse({ personalDetails: { websiteLinks: [bad] } }).success, bad).toBe(false);
      expect(ProfilePatchSchema.safeParse({ personalDetails: { socialLinks: [bad] } }).success, bad).toBe(false);
    }
  });

  it("accepts http(s) profile links and rejects more than the per-list caps", () => {
    expect(ProfilePatchSchema.safeParse({ personalDetails: { websiteLinks: ["https://example.com", "http://example.org/a"] } }).success).toBe(true);
    expect(ProfilePatchSchema.safeParse({ personalDetails: { socialLinks: ["https://social.example/me"] } }).success).toBe(true);
    expect(ProfilePatchSchema.safeParse({ personalDetails: { websiteLinks: Array.from({ length: 11 }, (_, i) => `https://example.com/${i}`) } }).success).toBe(false);
    expect(ProfilePatchSchema.safeParse({ personalDetails: { socialLinks: Array.from({ length: 21 }, (_, i) => `https://example.com/${i}`) } }).success).toBe(false);
  });

  it("enforces the same bio limit the editor and the draft validator use", () => {
    // Regression: the UI capped typing at 250, lib/profile-patch validateProfileDraft
    // rejected >250, and the schema accepted 1000 — three limits for one field.
    expect(ProfilePatchSchema.safeParse({ bio: "x".repeat(PROFILE_BIO_MAX) }).success).toBe(true);
    expect(ProfilePatchSchema.safeParse({ bio: "x".repeat(PROFILE_BIO_MAX + 1) }).success).toBe(
      false,
    );
  });
});
