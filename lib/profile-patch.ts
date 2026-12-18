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

export type ProfileAudience = "public" | "only_me";

/**
 * One bio limit, shared by the editor field cap, the draft validator and the
 * API schema. Three different numbers (250 in the UI, 1000 in the schema) meant
 * a value the editor accepted could still fail the PATCH, and a legacy longer
 * bio could block saving every other field.
 */
export const PROFILE_BIO_MAX = 250;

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
  "avatarUrl",
  "coverUrl",
  "category",
  "pinnedDetails",
  "personalDetails",
  "family",
  "tags",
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

function cleanUrls(values: unknown, maxCount = 20): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => isValidHttpUrl(value))
    .slice(0, maxCount);
}

function cleanStrings(values: unknown, maxCount = 20, maxLength = 40): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim().slice(0, maxLength))
    .filter(Boolean)
    .slice(0, maxCount);
}

function cleanAudience(value: unknown): ProfileAudience | undefined {
  return value === "public" || value === "only_me" ? value : undefined;
}

function cleanLongString(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : undefined;
}

/** Work rows: exact schema keys only, blank titles dropped, capped like the API. */
function cleanWorkRows(value: unknown): UnknownRecord[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return (value as UnknownRecord[])
    .filter((entry) => entry && typeof entry.title === "string" && entry.title.trim().length > 0)
    .slice(0, 10)
    .map((entry) => ({
      title: String(entry.title).trim().slice(0, 120),
      ...(typeof entry.company === "string" && entry.company.trim()
        ? { company: entry.company.trim().slice(0, 120) }
        : {}),
      ...(typeof entry.years === "string" && entry.years.trim()
        ? { years: entry.years.trim().slice(0, 40) }
        : {}),
    }));
}

/** Education rows: exact schema keys only, blank schools dropped, capped like the API. */
function cleanEducationRows(value: unknown): UnknownRecord[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return (value as UnknownRecord[])
    .filter((entry) => entry && typeof entry.school === "string" && entry.school.trim().length > 0)
    .slice(0, 10)
    .map((entry) => ({
      school: String(entry.school).trim().slice(0, 120),
      ...(typeof entry.year === "string" && entry.year.trim()
        ? { year: entry.year.trim().slice(0, 40) }
        : {}),
    }));
}

/** Audience map: closed vocabulary, unknown keys and values dropped. */
function cleanVisibility(source: unknown): Record<string, ProfileAudience> | undefined {
  if (!source || typeof source !== "object") return undefined;
  const record = source as UnknownRecord;
  const output: Record<string, ProfileAudience> = {};
  for (const key of PROFILE_AUDIENCE_KEYS) {
    const value = cleanAudience(record[key]);
    if (value) output[key] = value;
  }
  return output;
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
  // The editor caps typing at PROFILE_BIO_MAX; a value from any other caller
  // is trimmed here so the whole PATCH can never be rejected over a long bio.
  if (typeof patch.bio === "string" && patch.bio.length > PROFILE_BIO_MAX) {
    patch.bio = patch.bio.slice(0, PROFILE_BIO_MAX);
  }

  if (patch.personalDetails !== undefined) {
    const details = pick(patch.personalDetails, PERSONAL_DETAILS_KEYS);
    if (!details) {
      delete patch.personalDetails;
    } else {
      if (typeof details.phone === "string") {
        const phone = details.phone.trim().slice(0, 32);
        if (phone.length < 7) delete details.phone;
        else details.phone = phone;
      }
      // Every scalar cap below mirrors ProfilePatchSchema (`api-server/src/
      // routes/me.ts`) so a value that passes the editor cannot make the whole
      // PATCH 400. The schema is `.strict()`: an extra nested key would reject
      // the entire profile save, not just the offending field.
      for (const [key, max] of [
        ["location", 160],
        ["birthday", 40],
        ["gender", 40],
      ] as const) {
        if (details[key] !== undefined) {
          const cleaned = cleanLongString(details[key], max);
          if (cleaned === undefined) delete details[key];
          else details[key] = cleaned;
        }
      }
      if (details.genderVisibility !== undefined) {
        const audience = cleanAudience(details.genderVisibility);
        if (audience) details.genderVisibility = audience;
        else delete details.genderVisibility;
      }
      if (details.languages !== undefined) details.languages = cleanStrings(details.languages);
      // Caps mirror ProfilePatchSchema: 10 website links, 20 social links.
      // A larger list used to pass here and then reject the whole save.
      if (details.websiteLinks !== undefined)
        details.websiteLinks = cleanUrls(details.websiteLinks, 10);
      if (details.socialLinks !== undefined) details.socialLinks = cleanUrls(details.socialLinks, 20);
      if (details.hobbies !== undefined) details.hobbies = cleanStrings(details.hobbies);
      if (details.places !== undefined) details.places = cleanStrings(details.places, 20, 80);
      if (details.work !== undefined) {
        const work = cleanWorkRows(details.work);
        if (work) details.work = work;
        else delete details.work;
      }
      if (details.education !== undefined) {
        const education = cleanEducationRows(details.education);
        if (education) details.education = education;
        else delete details.education;
      }
      if (details.interests !== undefined) {
        const interests = pick(details.interests, INTEREST_KEYS);
        if (interests) {
          for (const key of INTEREST_KEYS) {
            if (interests[key] !== undefined) interests[key] = cleanStrings(interests[key], 30, 40);
          }
          details.interests = interests;
        } else {
          delete details.interests;
        }
      }
      const visibility = cleanVisibility(details.visibility) ?? {};
      // One key per decision (blueprint §4.1): the gender audience lives in
      // `visibility.gender`. The sign-up wizard used to write the duplicate
      // `genderVisibility` key, which the editor never read. Migrate a legacy
      // document forward on its next save: move the legacy value into the
      // canonical key, then drop it, so the document never carries two answers.
      if (visibility.gender === undefined) {
        const legacyGender = cleanAudience(details.genderVisibility);
        if (legacyGender) visibility.gender = legacyGender;
      }
      delete details.genderVisibility;
      if (Object.keys(visibility).length > 0) details.visibility = visibility;
      else delete details.visibility;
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

  return patch as Partial<UserProfile>;
}

/**
 * Human-readable problems in a draft. The modal shows the first one instead of
 * letting a doomed PATCH fail with a generic error.
 */
export function validateProfileDraft(profile: Partial<UserProfile>): string[] {
  const issues: string[] = [];
  if (!profile.displayName?.trim()) issues.push("Display name is required.");
  if ((profile.bio ?? "").length > PROFILE_BIO_MAX)
    issues.push(`Your bio must be ${PROFILE_BIO_MAX} characters or fewer.`);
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

/**
 * Audience for one field; missing metadata means public.
 *
 * `visibility[key]` is the only canonical storage. Accounts created by the
 * sign-up wizard before the two keys were unified carry `genderVisibility`
 * instead; it is read here as a fallback so an "Only me" choice made at
 * sign-up is never silently displayed as "Public". Writes always target
 * `visibility[key]`.
 */
export function audienceFor(
  profile: UserProfile | null | undefined,
  key: ProfileAudienceKey,
): ProfileAudience {
  const details = profile?.personalDetails;
  const canonical = details?.visibility?.[key];
  if (canonical === "public" || canonical === "only_me") return canonical;
  if (key === "gender") {
    const legacy = details?.genderVisibility;
    if (legacy === "public" || legacy === "only_me") return legacy;
  }
  return "public";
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
