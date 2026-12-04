import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();

interface ProfileRow {
  id: string;
  username: string;
  display_name: string;
  bio: string;
  avatar_url: string | null;
  cover_url: string | null;
  follower_count: number;
  following_count: number;
}

function toProfile(row: ProfileRow) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    avatarUrl: row.avatar_url,
    coverUrl: row.cover_url,
    followerCount: row.follower_count,
    followingCount: row.following_count,
  };
}

async function readProfile(uid: string): Promise<ProfileRow | null> {
  return supabase.getOne<ProfileRow>("profiles", {
    select: "id,username,display_name,bio,avatar_url,cover_url,follower_count,following_count",
    filters: { id: `eq.${uid}` },
  });
}

async function getOrCreateProfile(uid: string, displayName?: string, avatarUrl?: string): Promise<ProfileRow> {
  if (!supabase.isConfigured()) throw new Error("Profile storage is not configured");
  let profile = await readProfile(uid);
  if (profile) return profile;

  const row = {
    id: uid,
    username: `member_${uid.replace(/-/g, "").slice(0, 20)}` ,
    display_name: (displayName || "New member").trim().slice(0, 80) || "New member",
    bio: "",
    avatar_url: avatarUrl ?? null,
  };
  try {
    await supabase.insert("profiles", row);
  } catch {
    // A concurrent first login may have inserted the same UUID. Confirm it
    // exists before treating the insert conflict as a successful provision.
    profile = await readProfile(uid);
    if (profile) return profile;
    throw new Error("Could not initialize the authenticated profile");
  }
  profile = await readProfile(uid);
  if (!profile) throw new Error("Profile insert could not be confirmed");
  return profile;
}

router.get("/me", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  try {
    const profile = await getOrCreateProfile(req.auth!.uid, req.auth?.displayName, req.auth?.photoURL);
    res.json({ uid: req.auth!.uid, profile: toProfile(profile) });
  } catch {
    res.status(503).json({ error: "Profile service temporarily unavailable" });
  }
});

const UpdateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  bio: z.string().max(500).optional(),
  avatarUrl: z.string().url().max(2000).nullable().optional(),
  coverUrl: z.string().url().max(2000).nullable().optional(),
}).strict().refine(value => Object.keys(value).length > 0, "At least one profile field is required");

router.patch("/me", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  const parsed = UpdateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid profile update", details: parsed.error.flatten() });
    return;
  }
  try {
    const uid = req.auth!.uid;
    await getOrCreateProfile(uid, req.auth?.displayName, req.auth?.photoURL);
    const changes: Partial<Pick<ProfileRow, "display_name" | "bio" | "avatar_url" | "cover_url">> = {};
    if (parsed.data.displayName !== undefined) changes.display_name = parsed.data.displayName;
    if (parsed.data.bio !== undefined) changes.bio = parsed.data.bio;
    if (parsed.data.avatarUrl !== undefined) changes.avatar_url = parsed.data.avatarUrl;
    if (parsed.data.coverUrl !== undefined) changes.cover_url = parsed.data.coverUrl;
    await supabase.update("profiles", { id: uid }, changes);
    const profile = await readProfile(uid);
    if (!profile) { res.status(503).json({ error: "Profile update could not be confirmed" }); return; }
    res.json({ uid, profile: toProfile(profile) });
  } catch {
    res.status(503).json({ error: "Profile update temporarily unavailable" });
  }
});

export default router;