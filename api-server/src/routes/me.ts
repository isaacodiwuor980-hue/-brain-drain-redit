import { Router, type IRouter, type Request } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { isSafeHttpUrl } from "../lib/validators";
import { requireAuth } from "../middleware/auth";
import { mappedIdentity } from "../middleware/identity-map";
import { normalizeMatchTags } from "../../../lib/match-tags";
import { recordStylometry } from "../lib/stylometry";
import { config } from "../lib/config";
import { ageInYears, MIN_SIGNUP_AGE } from "../../../lib/signup-validation";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";

const router: IRouter = Router();

const PROFILE_SELECT =
  "id,username,display_name,bio,avatar_url,cover_url,category,pinned_details,personal_details,family,tags,offers_tags,needs_tags,accessibility_tags,follower_count,following_count,is_discoverable";

interface ProfileRow {
  id: string;
  username: string;
  display_name: string;
  bio: string;
  avatar_url: string | null;
  cover_url: string | null;
  category: string | null;
  pinned_details: string | null;
  personal_details: UserProfileJson;
  family: UserProfileJson;
  tags: UserProfileJson;
  offers_tags: string[] | null;
  needs_tags: string[] | null;
  accessibility_tags: string[] | null;
  follower_count: number;
  following_count: number;
  is_discoverable: boolean;
  mutual_match_opt_in?: boolean;
}
type UserProfileJson = Record<string, unknown>;

const categories = [
  "Blogger", "Political Figure", "Creator", "Artist", "Business",
  "Developer", "Student", "Researcher", "Public Figure", "Personal", "Other",
] as const;

/** Bounded interest list shared by every Interests category. */
const interestList = z.array(z.string().trim().min(1).max(40)).max(30).optional();
/** Audience vocabulary MindSpool can actually enforce. */
const audience = z.enum(["public", "only_me"]).optional();

/** Profile links are rendered into href attributes; reject executable URL schemes and embedded credentials. */
const profileLink = z.string().trim().max(2000).refine(
  (value) => /^https?:\/\/[^\s]+$/i.test(value) && isSafeHttpUrl(value),
  "Profile links must use HTTP or HTTPS",
);

/** Exported so tests can pin the exact contract `buildProfilePatch` must mirror. */
export const ProfilePatchSchema = z.object({
  username: z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_]+$/).optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  bio: z.string().max(1000).optional(),
  isDiscoverable: z.boolean().optional(),
  mutualMatchOptIn: z.boolean().optional(),
  avatarUrl: z.string().url().max(2000).refine(value => value.startsWith("https://"), "Avatar URL must use HTTPS").nullable().optional(),
  coverUrl: z.string().url().max(2000).refine(value => value.startsWith("https://"), "Cover URL must use HTTPS").nullable().optional(),
  category: z.enum(categories).nullable().optional(),
  pinnedDetails: z.string().max(1000).nullable().optional(),
  personalDetails: z.object({
    location: z.string().max(160).optional(),
    birthday: z.string().max(40).refine(
      value => (ageInYears(value) ?? MIN_SIGNUP_AGE) >= MIN_SIGNUP_AGE,
      `You must be at least ${MIN_SIGNUP_AGE} to use this service`,
    ).optional(),
    gender: z.string().max(40).optional(),
    // Audience for the gender field only: MindSpool has no friends graph, so
    // "public" and "only_me" are the only honest values.
    genderVisibility: z.enum(["public", "only_me"]).optional(),
    // Optional contact number collected at sign-up. Stored unverified; there is
    // no SMS verification channel in this product yet.
    phone: z.string().trim().min(7).max(32).optional(),
    languages: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    websiteLinks: z.array(profileLink).max(10).optional(),
    socialLinks: z.array(profileLink).max(20).optional(),
    // Edit-profile sections added in Phase 3. All live in the existing
    // personal_details jsonb — no DDL, no migration.
    hobbies: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    places: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    interests: z.object({
      music: interestList,
      tvShows: interestList,
      movies: interestList,
      games: interestList,
      sports: interestList,
    }).strict().optional(),
    work: z.array(z.object({
      title: z.string().trim().min(1).max(120),
      company: z.string().trim().max(120).optional(),
      years: z.string().trim().max(40).optional(),
    }).strict()).max(10).optional(),
    education: z.array(z.object({
      school: z.string().trim().min(1).max(120),
      year: z.string().trim().max(40).optional(),
    }).strict()).max(10).optional(),
    // Per-field audience. Limited to the values this product can actually
    // honour; a "friends" audience would be a lie with no friends graph.
    visibility: z.object({
      location: audience,
      birthday: audience,
      gender: audience,
      phone: audience,
      relationship: audience,
      work: audience,
      education: audience,
      hobbies: audience,
      interests: audience,
      places: audience,
    }).partial().strict().optional(),
  }).strict().optional(),
  family: z.object({
    relationship: z.string().max(80).optional(),
    spouse: z.string().max(120).optional(),
    parents: z.array(z.string().max(120)).max(10).optional(),
    children: z.array(z.string().max(120)).max(30).optional(),
    siblings: z.array(z.string().max(120)).max(30).optional(),
  }).strict().optional(),
  tags: z.object({
    pets: z.array(z.string().max(40)).max(30).optional(),
    sports: z.array(z.string().max(40)).max(30).optional(),
    movies: z.array(z.string().max(80)).max(30).optional(),
    instruments: z.array(z.string().max(60)).max(30).optional(),
  }).strict().optional(),
  // Mutual-match supply/demand tags. The schema bounds the payload; the
  // exact stored form (lowercase, underscored, deduped, capped) comes from
  // normalizeMatchTags so the matcher always compares normalized sets.
  offersTags: z.array(z.string().min(1).max(80)).max(60).optional(),
  needsTags: z.array(z.string().min(1).max(80)).max(60).optional(),
  accessibilityTags: z.array(z.string().min(1).max(80)).max(60).optional(),
}).strict().refine(value => Object.keys(value).length > 0, "At least one profile field is required");

function serializeProfile(row: ProfileRow, mutualMatchOptIn = false) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    isDiscoverable: row.is_discoverable === true,
    mutualMatchOptIn,
    avatarUrl: row.avatar_url || undefined,
    coverUrl: row.cover_url || undefined,
    category: row.category || undefined,
    pinnedDetails: row.pinned_details || undefined,
    personalDetails: row.personal_details || {},
    family: row.family || {},
    tags: row.tags || {},
    offersTags: row.offers_tags || [],
    needsTags: row.needs_tags || [],
    accessibilityTags: row.accessibility_tags || [],
    followerCount: row.follower_count,
    followingCount: row.following_count,
  };
}

async function mutualMatchFeatureAvailable(): Promise<boolean> {
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) return false;
  try {
    const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.mutual_match_v1", enabled: "eq.true" },
    });
    return flag?.enabled === true;
  } catch {
    // A missing flag/table or schema rollout must fail closed, never break /me.
    return false;
  }
}

async function mutualMatchConsentFor(userId: string): Promise<boolean> {
  try {
    const row = await supabase.getOne<{ mutual_match_opt_in: boolean }>("profiles", {
      select: "mutual_match_opt_in",
      filters: { id: `eq.${userId}` },
    });
    return row?.mutual_match_opt_in === true;
  } catch {
    // A feature flag cannot make an unapplied consent migration look enabled.
    return false;
  }
}

async function getOrCreateProfile(req: Request): Promise<ProfileRow> {
  const userId = req.mappedUserId!;
  let profile = await supabase.getOne<ProfileRow>("profiles", {
    select: PROFILE_SELECT,
    filters: { id: "eq." + userId },
  });
  if (profile) return profile;

  const safeAvatar = req.auth?.photoURL?.startsWith("https://") ? req.auth.photoURL : null;
  const initial: ProfileRow = {
    id: userId,
    // The UUID-derived default is unique and does not disclose the user's
    // Supabase Auth email address. Users can choose a public username later.
    username: "u_" + userId.replace(/-/g, "").slice(0, 30),
    display_name: req.auth?.displayName?.trim().slice(0, 80) || "New Builder",
    bio: "",
    avatar_url: safeAvatar,
    cover_url: null,
    category: null,
    pinned_details: null,
    personal_details: {},
    family: {},
    tags: {},
    offers_tags: [],
    needs_tags: [],
    accessibility_tags: [],
    follower_count: 0,
    following_count: 0,
    is_discoverable: true,
  };

  try {
    // A plain insert never updates an existing row. In particular, do not use
    // PostgREST merge-duplicates here: a concurrent first-login request may
    // already have saved personal details that this initialization must not
    // overwrite. A duplicate is handled by reading back the authoritative row.
    await supabase.insert("profiles", initial);
  } catch (error) {
    // A concurrent first-login request may have created the same primary key.
    // Only accept that race after reading back the row for this exact UUID.
    if (!(error instanceof SupabaseError) || error.status !== 409) throw error;
  }

  profile = await supabase.getOne<ProfileRow>("profiles", {
    select: PROFILE_SELECT,
    filters: { id: "eq." + userId },
  });
  if (!profile) throw new Error("Profile was not available after initialization");
  return profile;
}

// Only expose the verified Supabase Auth UUID bound to this request.
router.get("/me", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth, mappedIdentity(), (req, res) => {
  res.json({ uid: req.mappedUserId, mapped: true });
});

// Supabase Auth verifies the access token; profile reads and writes use the
// canonical UUID attached to that verified request.
router.get("/me/profile", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth, mappedIdentity(), async (req, res) => {
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Profile service unavailable" });
    return;
  }
  try {
    const profile = await getOrCreateProfile(req);
    const mutualMatchOptIn = await mutualMatchConsentFor(profile.id);
    res.json({ profile: serializeProfile(profile, mutualMatchOptIn), source: "supabase" });
  } catch (error) {
    req.log?.error?.({ status: error instanceof SupabaseError ? error.status : undefined }, "Profile fetch failed");
    res.status(502).json({ error: "Profile service unavailable" });
  }
});

router.patch("/me/profile", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth, mappedIdentity(401), async (req, res) => {
  const parsed = ProfilePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid profile update", details: parsed.error.flatten() });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Profile service unavailable" });
    return;
  }

  const input = parsed.data;
  if (input.mutualMatchOptIn === true && !(await mutualMatchFeatureAvailable())) {
    res.status(404).json({ error: "Mutual matching is not released", code: "FEATURE_DISABLED" });
    return;
  }
  const changes: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.username !== undefined) changes.username = input.username.toLowerCase();
  if (input.displayName !== undefined) changes.display_name = input.displayName;
  if (input.bio !== undefined) changes.bio = input.bio;
  if (input.isDiscoverable !== undefined) changes.is_discoverable = input.isDiscoverable;
  if (input.avatarUrl !== undefined) changes.avatar_url = input.avatarUrl;
  if (input.coverUrl !== undefined) changes.cover_url = input.coverUrl;
  if (input.category !== undefined) changes.category = input.category;
  if (input.pinnedDetails !== undefined) changes.pinned_details = input.pinnedDetails;
  if (input.personalDetails !== undefined) changes.personal_details = input.personalDetails;
  if (input.family !== undefined) changes.family = input.family;
  if (input.tags !== undefined) changes.tags = input.tags;
  if (input.offersTags !== undefined) changes.offers_tags = normalizeMatchTags(input.offersTags);
  if (input.needsTags !== undefined) changes.needs_tags = normalizeMatchTags(input.needsTags);
  if (input.accessibilityTags !== undefined) {
    changes.accessibility_tags = normalizeMatchTags(input.accessibilityTags);
  }

  try {
    // Initialize the row first so a first profile edit is not silently lost.
    const before = await getOrCreateProfile(req);
    await supabase.update("profiles", { id: req.mappedUserId! }, changes);
    if (input.mutualMatchOptIn !== undefined) {
      const consentUpdated = await supabase.rpc<unknown>("set_mutual_match_opt_in_v1", {
        p_uid: req.mappedUserId!,
        p_enabled: input.mutualMatchOptIn,
      });
      if (consentUpdated !== true) {
        res.status(409).json({ error: "Mutual-match consent could not be confirmed", code: "CONSENT_UPDATE_FAILED" });
        return;
      }
    }
    const saved = await supabase.getOne<ProfileRow>("profiles", {
      select: PROFILE_SELECT,
      filters: { id: "eq." + req.mappedUserId! },
    });
    if (!saved) {
      res.status(502).json({ error: "Profile update could not be confirmed" });
      return;
    }
    // Stylometry EMA: only when the bio actually changed (gated off unless
    // mutual match is fully released; never fails the profile write).
    if (input.bio !== undefined && before?.bio !== input.bio) {
      void recordStylometry(req.mappedUserId!, input.bio);
    }
    const mutualMatchOptIn = await mutualMatchConsentFor(saved.id);
    res.json({ profile: serializeProfile(saved, mutualMatchOptIn), source: "supabase" });
  } catch (error) {
    req.log?.error?.({ status: error instanceof SupabaseError ? error.status : undefined }, "Profile update failed");
    if (error instanceof SupabaseError && error.status === 409) {
      res.status(409).json({ error: "Username is already in use" });
      return;
    }
    res.status(502).json({ error: "Profile update could not be confirmed" });
  }
});

export default router;
