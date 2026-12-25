/**
 * Maps a `UserProfile` document to the exact shape `PATCH /api/me/profile`
 * accepts.
 *
 * Why this exists: the edit-profile modal (and, before Phase 2, the bookmark
 * button) called `updateProfile(profile)` with the *whole* profile. The API
 * schema is `.strict()`, so `id`, `followerCount`, `bookmarkedPostIds` and any
 * other local-only field produced a 400 and the edit silently failed. Every
 * write now goes through `buildProfilePatch`, which makes that class of bug
 * impossible regardless of what a caller passes.
 *
 * Keep this list in sync with `ProfilePatchSchema` in
 * `api-server/src/routes/me.ts`; `lib/profile-patch.test.ts` asserts the two
 * agree key-for-key.
 */
import type { UserProfile } from "./types";
import { normalizeMatchTags } from "./match-tags";

export type ProfileAudience = "public" | "only_me";

export type ProfileAudienceKey =
  | "location"
  | "birthday"
  | "gender"
  | "phone"
  | "relationship"
  | "work"
  | "education"
  | "hobbies"
  | "interests"
  | "places";

export const PROFILE_AUDIENCE_KEYS: ProfileAudienceKey[] = [
  "location",
  "birthday",
  "gender",
  "phone",
  "relationship",
  "work",
  "education",
  "hobbies",
  "interests",
  "places",
];

export const PROFILE_PATCH_KEYS = [
  "username",
  "displayName",
  "bio",
  "isDiscoverable",
  "mutualMatchOptIn",
  "avatarUrl",
  "coverUrl",
  "category",
  "pinnedDetails",
  "personalDetails",
  "family",
  "tags",
  "offersTags",
  "needsTags",
  "accessibilityTags",
] as const;

export const PERSONAL_DETAILS_KEYS = [
  "location",
  "birthday",
  "gender",
  "genderVisibility",
  "phone",
  "languages",
  "websiteLinks",
  "socialLinks",
  "hobbies",
  "interests",
  "places",
  "work",
  "education",
  "visibility",
] as const;

export const FAMILY_KEYS = ["relationship", "spouse", "parents", "children", "siblings"] as const;

export const TAGS_KEYS = ["pets", "sports", "movies", "instruments"] as const;

export const INTEREST_KEYS = ["music", "tvShows", "movies", "games", "sports"] as const;

type UnknownRecord = Record<string, unknown>;

const HTTP_URL = /^https?:\/\/[^\s]+$/i;

export function isValidHttpUrl(value: string): boolean {
  return HTTP_URL.test(value.trim());
}

function cleanUrls(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => isValidHttpUrl(value))
    .slice(0, 20);
}

function cleanStrings(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean);
}

function pick(source: unknown, keys: readonly string[]): UnknownRecord | undefined {
  if (!source || typeof source !== "object") return undefined;
  const record = source as UnknownRecord;
  const output: UnknownRecord = {};
  for (const key of keys) {
    if (record[key] !== undefined) output[key] = record[key];
  }
  return output;
}

/**
 * Returns only the keys the API accepts, dropping unknown/local-only fields.
 * Nested objects are filtered too, so a stale client cannot smuggle an
 * unrecognised key that would fail `.strict()`.
 */
export function buildProfilePatch(input: Partial<UserProfile>): Partial<UserProfile> {
  const patch: UnknownRecord = {};
  for (const key of PROFILE_PATCH_KEYS) {
    const value = (input as UnknownRecord)[key];
    if (value === undefined) continue;
    patch[key] = value;
  }

  // Normalise scalar fields the API validates strictly, so a blank input can
  // never turn a save into a 400.
  for (const key of ["avatarUrl", "coverUrl"] as const) {
    if (patch[key] === "") patch[key] = null;
  }
  if (patch.category === "") patch.category = null;

  if (patch.personalDetails !== undefined) {
    const details = pick(patch.personalDetails, PERSONAL_DETAILS_KEYS);
    if (!details) {
      delete patch.personalDetails;
    } else {
      if (typeof details.phone === "string" && details.phone.trim().length < 7)
        delete details.phone;
      if (details.languages !== undefined) details.languages = cleanStrings(details.languages);
      if (details.websiteLinks !== undefined)
        details.websiteLinks = cleanUrls(details.websiteLinks);
      if (details.socialLinks !== undefined) details.socialLinks = cleanUrls(details.socialLinks);
      if (details.hobbies !== undefined) details.hobbies = cleanStrings(details.hobbies);
      if (details.places !== undefined) details.places = cleanStrings(details.places);
      if (details.work !== undefined && Array.isArray(details.work)) {
        details.work = (details.work as UnknownRecord[]).filter(
          (entry) => typeof entry?.title === "string" && entry.title.trim().length > 0,
        );
      }
      if (details.education !== undefined && Array.isArray(details.education)) {
        details.education = (details.education as UnknownRecord[]).filter(
          (entry) => typeof entry?.school === "string" && entry.school.trim().length > 0,
        );
      }
      if (details.interests !== undefined) {
        const interests = pick(details.interests, INTEREST_KEYS);
        if (interests) {
          for (const key of INTEREST_KEYS) {
            if (interests[key] !== undefined) interests[key] = cleanStrings(interests[key]);
          }
          details.interests = interests;
        } else {
          delete details.interests;
        }
      }
      details.visibility = pick(details.visibility, PROFILE_AUDIENCE_KEYS);
      if (details.visibility && Object.keys(details.visibility).length === 0)
        delete details.visibility;
      patch.personalDetails = details;
    }
  }
  if (patch.family !== undefined) {
    const family = pick(patch.family, FAMILY_KEYS);
    patch.family = family;
    if (family === undefined) delete patch.family;
  }
  if (patch.tags !== undefined) {
    const tags = pick(patch.tags, TAGS_KEYS);
    patch.tags = tags;
    if (tags === undefined) delete patch.tags;
  }
  // Mutual-match tags are compared as normalized sets by the matcher, so the
  // browser must store exactly the form the server will compare against.
  for (const key of ["offersTags", "needsTags", "accessibilityTags"] as const) {
    if (patch[key] !== undefined) patch[key] = normalizeMatchTags(patch[key]);
  }

  return patch as Partial<UserProfile>;
}

/**
 * Human-readable problems in a draft. The modal shows the first one instead of
 * letting a doomed PATCH fail with a generic error.
 */
export function validateProfileDraft(profile: Partial<UserProfile>): string[] {
  const issues: string[] = [];
  if (!profile.displayName?.trim()) issues.push("Display name is required.");
  if ((profile.bio ?? "").length > 250) issues.push("Your bio must be 250 characters or fewer.");
  for (const key of ["avatarUrl", "coverUrl"] as const) {
    const value = profile[key];
    if (value && !isValidHttpUrl(value))
      issues.push("Image URLs must start with https:// or http://.");
  }
  const details = profile.personalDetails;
  const urlFields: Array<[string[], string]> = [
    [details?.websiteLinks ?? [], "Website links"],
    [details?.socialLinks ?? [], "Social links"],
  ];
  for (const [values, label] of urlFields) {
    if (values.some((value) => !isValidHttpUrl(value))) {
      issues.push(`${label} must be full URLs starting with https://.`);
    }
  }
  if (details?.phone && details.phone.trim().length < 7) {
    issues.push("Phone numbers need at least 7 digits, or leave the field blank.");
  }
  return issues;
}

export function isEmptyProfilePatch(patch: Partial<UserProfile>): boolean {
  return Object.keys(patch).length === 0;
}

/** Audience for one field; missing metadata means public. */
export function audienceFor(
  profile: UserProfile | null | undefined,
  key: ProfileAudienceKey,
): ProfileAudience {
  return profile?.personalDetails?.visibility?.[key] ?? "public";
}

/** Splits a comma-separated input into a clean, bounded list. */
export function parseList(value: string, max = 20, maxLength = 80): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, max)
    .map((entry) => entry.slice(0, maxLength));
}

export function formatList(values: string[] | undefined): string {
  return (values ?? []).join(", ");
}
