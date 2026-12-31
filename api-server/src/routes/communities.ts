import { createHash, createHmac, randomUUID } from "node:crypto";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase";
import { isSafeHttpUrl } from "../lib/validators";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { CIRCLE_RELEASE_GATES } from "../lib/circle-release-gates";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { lookupMappedIdentity, requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { CURATED_CIRCLE_TAGS, MAX_CIRCLE_TAGS } from "../../../lib/circle-admin";

const router: IRouter = Router();
const IdSchema = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const UsernameSchema = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_]+$/);

const CreateCircleSchema = z.object({
  name: z.string().trim().min(3).max(60),
  description: z.string().max(2000).default(""),
  icon: z.string().max(60).nullable().optional(),
  image: z.string().url().max(2000).refine(isSafeHttpUrl, "Image URL must use HTTP or HTTPS").nullable().optional(),
  weeklyGoal: z.string().max(160).nullable().optional(),
  privacy: z.enum(["public", "restricted", "private"]).default("public"),
  category: z.string().max(80).nullable().optional(),
  // Same curated taxonomy and cap the app enforces (lib/circle-admin.ts), so a
  // Circle can never be created with tags its own editor would drop.
  tags: z.array(z.string().trim().toLowerCase()).max(MAX_CIRCLE_TAGS)
    .refine((tags) => new Set(tags).size === tags.length, "Tags must be unique")
    .refine(
      (tags) => tags.every((tag) => (CURATED_CIRCLE_TAGS as readonly string[]).includes(tag)),
      "Unknown Circle tag",
    )
    .default([]),
  language: z.string().max(24).nullable().optional(),
  location: z.string().max(160).nullable().optional(),
  allowMature: z.boolean().default(false),
}).strict();

/** Circle settings write surface. Private privacy is separately hard-gated by CIRCLE_RELEASE_GATES.invitations. */
const CircleSettingsSchema = z.object({
  name: z.string().trim().min(3).max(60).optional(),
  description: z.string().max(2000).optional(),
  tags: z.array(z.string().trim().toLowerCase()).max(MAX_CIRCLE_TAGS)
    .refine((tags) => new Set(tags).size === tags.length, "Tags must be unique")
    .refine(
      (tags) => tags.every((tag) => (CURATED_CIRCLE_TAGS as readonly string[]).includes(tag)),
      "Unknown Circle tag",
    )
    .optional(),
  privacy: z.enum(["public", "restricted", "private"]).optional(),
}).strict().refine((body) => Object.keys(body).length > 0, "No Circle settings supplied");

const CharterSchema = z.object({
  mission: z.string().trim().min(1).max(240),
  scope: z.string().trim().min(1).max(2000),
}).strict();

const RoleSchema = z.object({
  role: z.enum(["curator", "contributor", "observer"]),
}).strict();

const EventIdSchema = z.string().uuid();
const CircleEventInputSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().max(3000).default(""),
  location: z.string().trim().max(200).default(""),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
}).strict().superRefine((event, context) => {
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["endsAt"], message: "Event end must be after its start." });
  } else if (end - start > 7 * 24 * 60 * 60 * 1000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["endsAt"], message: "Circle events cannot exceed seven days." });
  }
});
const CircleEventRsvpSchema = z.object({
  status: z.enum(["going", "interested", "not_going"]),
}).strict();

const InvitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const CreateInvitationSchema = z.object({
  targetUsername: UsernameSchema.optional().nullable(),
  maxUses: z.number().int().min(1).max(50).default(1),
  expiresInDays: z.number().int().min(1).max(90).default(7),
}).strict().superRefine((input, context) => {
  if (input.targetUsername && input.maxUses !== 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxUses"],
      message: "Targeted invitations must be single-use.",
    });
  }
});
const InvitationTokenBodySchema = z.object({ token: InvitationTokenSchema }).strict();
const InvitationIdSchema = z.string().uuid();

interface CommunityEventRow {
  event_id: string;
  community_id: string;
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  status: "scheduled" | "cancelled";
  created_by: string | null;
  created_at: string;
  updated_at: string;
  going_count: number;
  interested_count: number;
  viewer_rsvp: "going" | "interested" | null;
  viewer_can_manage: boolean;
}
interface CommunityEventWriteRow {
  event_id: string;
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  status: "scheduled" | "cancelled";
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface CommunityInvitationRow {
  invitation_id: string;
  created_by: string | null;
  target_user_id: string | null;
  max_uses: number;
  use_count: number;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}
interface CommunityInvitationPreviewRow {
  community_id: string;
  name: string;
  description: string;
  icon: string | null;
  image: string | null;
  member_count: number;
  privacy: "public" | "restricted" | "private";
  expires_at: string;
  max_uses: number;
  use_count: number;
}
interface CommunityInvitationCreateRow {
  invitation_id: string;
  expires_at: string;
  max_uses: number;
  use_count: number;
  revoked_at: string | null;
}

function hashCommunityInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
function deriveCommunityInvitationToken(communityId: string, actorId: string, requestId: string): string {
  const secret = config.circleInvitations.tokenSecret;
  if (new TextEncoder().encode(secret).byteLength < 32) {
    throw new Error("Circle invitation token secret is not configured");
  }
  return createHmac("sha256", secret)
    .update(`mindspool-circle-invitation:v1\n${communityId}\n${actorId}\n${requestId}`, "utf8")
    .digest("base64url");
}
function invitationStatus(row: Pick<CommunityInvitationRow, "expires_at" | "max_uses" | "use_count" | "revoked_at">): "active" | "used" | "expired" | "revoked" {
  if (row.revoked_at) return "revoked";
  if (Date.parse(row.expires_at) <= Date.now()) return "expired";
  if (row.use_count >= row.max_uses) return "used";
  return "active";
}

const RequestIdSchema = z.string().uuid();
const CATALOGUE_SIZE = 100;
const MEMBER_PAGE_SIZE = 200;
function readIdempotencyKey(req: Request, res: Response): string | null {
  const parsed = RequestIdSchema.safeParse(req.header("Idempotency-Key"));
  if (!parsed.success) {
    res.status(400).json({
      error: "A valid UUID Idempotency-Key header is required for Circle governance writes",
      code: "INVALID_IDEMPOTENCY_KEY",
    });
    return null;
  }
  return parsed.data;
}

interface CircleRow {
  id: string;
  name: string;
  description: string;
  image: string | null;
  icon: string | null;
  member_count: number;
  weekly_goal: string | null;
  created_at: string;
  created_by: string | null;
  privacy: "public" | "restricted" | "private";
  category: string | null;
  tags: string[];
  language: string | null;
  location: string | null;
  allow_mature: boolean;
  cover_image: string | null;
  charter_mission: string | null;
  charter_scope: string | null;
  is_active: boolean;
}
interface MembershipRow {
  community_id: string;
  user_id: string;
  role: string;
  membership_status: "active" | "pending";
  joined_at: string;
}


const AdminRoleSchema = z.enum(["co_owner", "admin", "moderator"]);
const AdminAssignmentSchema = z.object({
  memberUsername: UsernameSchema,
  role: AdminRoleSchema,
  membershipApproval: z.boolean().default(false),
  roleAssignment: z.boolean().default(false),
  contentModeration: z.boolean().default(false),
}).strict();

interface CircleAdminAssignmentRow {
  user_id: string;
  admin_role: "owner" | "co_owner" | "admin" | "moderator";
  membership_approval: boolean;
  role_assignment: boolean;
  content_moderation: boolean;
  assigned_at: string;
}

function databaseErrorCode(error: unknown): string {
  return parseSupabaseErrorBody(error).code;
}

function requireSharedCircles(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedCircles) {
    res.status(404).json({ error: "Shared Circles are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!config.features.sharedCommunitiesEnabled) {
    res.status(404).json({ error: "Shared Circles are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_communities_v1")(_req, res, next);
}
function requireCircleEvents(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.events || !config.features.sharedCircleEventsEnabled) {
    res.status(404).json({ error: "Circle events are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_community_events_v1")(_req, res, next);
}
function requireCircleInvitations(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.invitations || !config.features.sharedCircleInvitationsEnabled) {
    res.status(404).json({ error: "Circle invitations are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_community_invitations_v1")(_req, res, next);
}
function requirePrivateCircleInvitations(req: Request, res: Response, next: NextFunction) {
  if (req.body?.privacy !== "private") return next();
  return requireCircleInvitations(req, res, next);
}
function inFilter(values: string[]) {
  return `in.(${values.map((value) => `"${value}"`).join(",")})`;
}
function mapCircle(row: CircleRow, membership?: MembershipRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    image: row.image ?? row.cover_image ?? undefined,
    coverImage: row.cover_image ?? row.image ?? undefined,
    icon: row.icon ?? undefined,
    memberCount: row.member_count,
    weeklyGoal: row.weekly_goal ?? undefined,
    active: row.is_active,
    createdBy: row.created_by ?? undefined,
    privacy: row.privacy,
    category: row.category ?? undefined,
    tags: Array.isArray(row.tags) ? row.tags : [],
    language: row.language ?? undefined,
    location: row.location ?? undefined,
    allowMature: row.allow_mature,
    charter: row.charter_mission && row.charter_scope
      ? { mission: row.charter_mission, scope: row.charter_scope }
      : undefined,
    isJoined: membership?.membership_status === "active",
    joinStatus: membership?.membership_status === "active"
      ? "member"
      : membership?.membership_status === "pending" ? "pending" : "not_member",
    role: membership?.role ?? undefined,
    createdAt: Date.parse(row.created_at),
  };
}
function handleUnavailable(res: Response) {
  res.status(503).json({ error: "Circle service temporarily unavailable", code: "CIRCLES_UNAVAILABLE" });
}

router.get("/communities", requireSharedCircles, optionalAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!supabase.isConfigured()) {
    handleUnavailable(res);
    return;
  }
  try {
    const publicRows = await supabase.get<CircleRow>("communities", {
      select: "id,name,description,image,icon,member_count,weekly_goal,created_at,created_by,privacy,category,tags,language,location,allow_mature,cover_image,charter_mission,charter_scope,is_active",
      filters: { is_active: "eq.true", privacy: "in.(public,restricted)" },
      order: [
        { column: "member_count", ascending: false },
        { column: "created_at", ascending: false },
      ],
      limit: 101,
    });
    // The catalogue shows the largest Circles plus every Circle the viewer
    // belongs to. It used to fail outright once there were more than 100.
    const hasMore = publicRows.length > CATALOGUE_SIZE;
    let rows = publicRows.slice(0, CATALOGUE_SIZE);
    let memberships: MembershipRow[] = [];
    if (req.auth?.uid) {
      try {
        const mapped = await lookupMappedIdentity(req.auth.uid);
        if (mapped) {
          memberships = await supabase.get<MembershipRow>("community_members", {
            select: "community_id,user_id,role,membership_status,joined_at",
            filters: { user_id: `eq.${mapped}`, membership_status: "in.(active,pending)" },
            order: { column: "joined_at", ascending: false },
            limit: 500,
          });
          const shown = new Set(rows.map((row) => row.id));
          const missing = memberships.filter((membership) => !shown.has(membership.community_id));
          for (const [status, privacy] of [["active", "in.(public,restricted,private)"], ["pending", "in.(public,restricted)"]] as const) {
            const ids = missing.filter((m) => m.membership_status === status).map((m) => m.community_id);
            for (let start = 0; start < ids.length; start += 100) {
              rows = rows.concat(await supabase.get<CircleRow>("communities", {
                select: "id,name,description,image,icon,member_count,weekly_goal,created_at,created_by,privacy,category,tags,language,location,allow_mature,cover_image,charter_mission,charter_scope,is_active",
                filters: { id: inFilter(ids.slice(start, start + 100)), is_active: "eq.true", privacy },
                limit: 100,
              }));
            }
          }
        }
      } catch {
        // The public catalogue remains useful without personalization.
        memberships = [];
        rows = publicRows.slice(0, CATALOGUE_SIZE);
      }
    }
    if (rows.some((row) => !IdSchema.safeParse(row.id).success)) {
      handleUnavailable(res);
      return;
    }
    rows = [...rows].sort((left, right) =>
      right.member_count - left.member_count || Date.parse(right.created_at) - Date.parse(left.created_at)
    );
    const memberByCircle = new Map(memberships.map((membership) => [membership.community_id, membership]));
    res.json({
      communities: rows.map((row) => mapCircle(row, memberByCircle.get(row.id))),
      hasMore,
      source: "supabase",
    });
  } catch {
    handleUnavailable(res);
  }
});

router.get("/communities/:id", requireSharedCircles, optionalAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = IdSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const row = await supabase.getOne<CircleRow>("communities", {
      select: "id,name,description,image,icon,member_count,weekly_goal,created_at,created_by,privacy,category,tags,language,location,allow_mature,cover_image,charter_mission,charter_scope,is_active",
      filters: { id: `eq.${parsed.data}`, is_active: "eq.true" },
    });
    if (!row) {
      res.status(404).json({ error: "Circle not found" });
      return;
    }
    let membership: MembershipRow | undefined;
    if (req.auth?.uid) {
      const mapped = await lookupMappedIdentity(req.auth.uid);
      if (mapped) membership = await supabase.getOne<MembershipRow>("community_members", {
        select: "community_id,user_id,role,membership_status,joined_at",
        filters: { community_id: `eq.${parsed.data}`, user_id: `eq.${mapped}` },
      }) ?? undefined;
    }
    if (row.privacy === "private" && membership?.membership_status !== "active") {
      res.status(404).json({ error: "Circle not found" });
      return;
    }
    res.json({ community: mapCircle(row, membership), source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.get("/communities/:id/members", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  const offset = z.coerce.number().int().min(0).max(100_000).default(0).safeParse(req.query.offset);
  if (!offset.success) {
    res.status(400).json({ error: "Invalid member page" });
    return;
  }
  try {
    const actor = await supabase.getOne<MembershipRow>("community_members", {
      select: "community_id,user_id,role,membership_status,joined_at",
      filters: { community_id: `eq.${id.data}`, user_id: `eq.${req.mappedUserId}` },
    });
    if (!actor || actor.membership_status !== "active") {
      res.status(403).json({ error: "Active Circle membership required" });
      return;
    }
    const memberFilters: Record<string, string> = { community_id: `eq.${id.data}` };
    let canReviewPending = actor.role === "steward" || actor.role === "curator";
    if (!canReviewPending) {
      const adminPermission = await supabase.getOne<{ user_id: string }>("community_admin_assignments", {
        select: "user_id",
        filters: {
          community_id: `eq.${id.data}`,
          user_id: `eq.${req.mappedUserId}`,
          membership_approval: "eq.true",
          revoked_at: "is.null",
        },
      });
      canReviewPending = Boolean(adminPermission);
    }
    if (!canReviewPending) {
      memberFilters.membership_status = "eq.active";
    }
    const members = await supabase.get<MembershipRow>("community_members", {
      select: "community_id,user_id,role,membership_status,joined_at",
      filters: memberFilters,
      // "pending" sorts above "active", so requests to review come first.
      order: [
        { column: "membership_status", ascending: false },
        { column: "joined_at", ascending: true },
        { column: "user_id", ascending: true },
      ],
      limit: MEMBER_PAGE_SIZE + 1,
      offset: offset.data,
    });
    const nextOffset = members.length > MEMBER_PAGE_SIZE ? offset.data + MEMBER_PAGE_SIZE : null;
    members.length = Math.min(members.length, MEMBER_PAGE_SIZE);
    const userIds = [...new Set(members.map((member) => member.user_id))];
    const profiles = userIds.length ? await supabase.get<{
      id: string; username: string; display_name: string; avatar_url: string | null;
    }>("profiles", {
      select: "id,username,display_name,avatar_url",
      filters: { id: inFilter(userIds) },
      limit: userIds.length,
    }) : [];
    const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
    const visibleMembers = members.flatMap((member) => {
      const profile = profileById.get(member.user_id);
      if (!profile?.username) return [];
      return [{
        username: profile.username,
        displayName: profile.display_name?.trim() || profile.username,
        avatarUrl: profile.avatar_url ?? undefined,
        role: member.role,
        membershipStatus: member.membership_status,
        joinedAt: Date.parse(member.joined_at),
      }];
    });
    res.setHeader("Cache-Control", "no-store");
    res.json({ members: visibleMembers, nextOffset, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.post("/communities", requireSharedCircles, requireAuth, requireMappedIdentity, requirePrivateCircleInvitations, async (req, res) => {
  const parsed = CreateCircleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid Circle", details: parsed.error.flatten() });
    return;
  }
  try {
    const input = parsed.data;
    const created = await supabase.rpc<CircleRow>("create_community_v1", {
      p_community_id: randomUUID(),
      p_user_id: req.mappedUserId!,
      p_name: input.name,
      p_description: input.description,
      p_icon: input.icon ?? null,
      p_image: input.image ?? null,
      p_weekly_goal: input.weeklyGoal ?? null,
      p_privacy: input.privacy,
      p_category: input.category ?? null,
      p_tags: input.tags,
      p_language: input.language ?? null,
      p_location: input.location ?? null,
      p_allow_mature: input.allowMature,
    });
    if (!created || typeof created !== "object" || typeof created.id !== "string") {
      handleUnavailable(res);
      return;
    }
    const community = await supabase.getOne<CircleRow>("communities", {
      select: "id,name,description,image,icon,member_count,weekly_goal,created_at,created_by,privacy,category,tags,language,location,allow_mature,cover_image,charter_mission,charter_scope,is_active",
      filters: { id: `eq.${created.id}` },
    });
    if (!community || community.created_by !== req.mappedUserId) {
      handleUnavailable(res);
      return;
    }
    const member = await supabase.getOne<MembershipRow>("community_members", {
      select: "community_id,user_id,role,membership_status,joined_at",
      filters: { community_id: `eq.${community.id}`, user_id: `eq.${req.mappedUserId}` },
    });
    res.status(201).json({ community: mapCircle(community, member ?? undefined), source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.post("/communities/:id/join", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const status = await supabase.rpc<string>("join_community_v1", {
      p_community_id: id.data,
      p_user_id: req.mappedUserId!,
    });
    if (status === "not_found") {
      res.status(404).json({ error: "Circle not found" });
      return;
    }
    if (status === "invite_required") {
      res.status(403).json({ error: "This Circle is invite-only", code: "INVITE_REQUIRED" });
      return;
    }
    if (status === "banned") {
      res.status(403).json({ error: "You cannot join this Circle", code: "CIRCLE_BANNED" });
      return;
    }
    if (status !== "active" && status !== "pending") {
      handleUnavailable(res);
      return;
    }
    res.status(status === "pending" ? 202 : 200).json({
      communityId: id.data,
      joinStatus: status === "active" ? "member" : "pending",
      source: "supabase",
    });
  } catch {
    handleUnavailable(res);
  }
});

// Leaving a Circle is an owner-authorized membership erasure operation. It
// remains available while Circle discovery and joining are disabled.
router.post("/communities/:id/leave", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const status = await supabase.rpc<string>("leave_community_v1", {
      p_community_id: id.data,
      p_user_id: req.mappedUserId!,
    });
    if (status === "steward_transfer_required") {
      res.status(409).json({ error: "Transfer stewardship before leaving this Circle", code: "STEWARD_TRANSFER_REQUIRED" });
      return;
    }
    if (status === "not_found") {
      res.status(404).json({ error: "Circle not found" });
      return;
    }
    if (status !== "left" && status !== "not_member") {
      handleUnavailable(res);
      return;
    }
    res.json({ communityId: id.data, left: status === "left", source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.post("/communities/:id/members/:username/approve", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  if (!id.success || !username.success) {
    res.status(400).json({ error: "Invalid approval request" });
    return;
  }
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${username.data.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Circle member not found" });
      return;
    }
    const approved = await supabase.rpc<boolean>("approve_community_member_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
    });
    if (approved !== true) {
      res.status(403).json({ error: "Only an authorized Circle member or administrator can approve pending members" });
      return;
    }
    res.json({ communityId: id.data, username: target.username, approved: true, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.patch("/communities/:id/members/:username/role", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  const body = RoleSchema.safeParse(req.body);
  if (!id.success || !username.success || !body.success) {
    res.status(400).json({ error: "Invalid role change" });
    return;
  }
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${username.data.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Circle member not found" });
      return;
    }
    const changed = await supabase.rpc<boolean>("set_community_member_role_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
      p_role: body.data.role,
    });
    if (changed !== true) {
      res.status(403).json({ error: "Only the active steward can change Circle roles" });
      return;
    }
    res.json({ communityId: id.data, username: target.username, role: body.data.role, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

// Ownership transfer remains available while discovery/joining are disabled:
// an owner must be able to transfer stewardship before using the leave route.
router.post("/communities/:id/transfer-stewardship", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const body = z.object({ memberUsername: UsernameSchema }).strict().safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid stewardship transfer" });
    return;
  }
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${body.data.memberUsername.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Circle member not found" });
      return;
    }
    const transferred = await supabase.rpc<boolean>("transfer_community_stewardship_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
    });
    if (transferred !== true) {
      res.status(403).json({ error: "Only the active steward can transfer stewardship to an active member" });
      return;
    }
    res.json({ communityId: id.data, memberUsername: target.username, transferred: true, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

/**
 * Rename / re-describe / retag / re-scope a shared Circle. Every field is
 * optional but at least one is required; the RPC re-checks stewardship itself so
 * this endpoint cannot be used to write another steward's Circle.
 */
router.patch("/communities/:id/settings", requireSharedCircles, requireAuth, requireMappedIdentity, requirePrivateCircleInvitations, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const body = CircleSettingsSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle settings", details: body.success ? undefined : body.error.flatten() });
    return;
  }
  try {
    const updated = await supabase.rpc<boolean>("update_community_admin_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_name: body.data.name ?? null,
      p_description: body.data.description ?? null,
      p_tags: body.data.tags ?? null,
      p_privacy: body.data.privacy ?? null,
    });
    if (updated !== true) {
      res.status(403).json({ error: "Only the active steward, Owner or Co-Owner can change Circle settings" });
      return;
    }
    const community = await supabase.getOne<CircleRow>("communities", {
      select: "id,name,description,image,icon,member_count,weekly_goal,created_at,created_by,privacy,category,tags,language,location,allow_mature,cover_image,charter_mission,charter_scope,is_active",
      filters: { id: `eq.${id.data}` },
    });
    if (!community) {
      handleUnavailable(res);
      return;
    }
    const membership = await supabase.getOne<MembershipRow>("community_members", {
      select: "community_id,user_id,role,membership_status,joined_at",
      filters: { community_id: `eq.${id.data}`, user_id: `eq.${req.mappedUserId}` },
    });
    res.json({ community: mapCircle(community, membership ?? undefined), source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.patch("/communities/:id/charter", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const body = CharterSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle charter" });
    return;
  }
  try {
    const updated = await supabase.rpc<boolean>("update_community_charter_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_mission: body.data.mission,
      p_scope: body.data.scope,
    });
    if (updated !== true) {
      res.status(403).json({ error: "Only the active steward, Owner or Co-Owner can change the Circle charter" });
      return;
    }
    res.json({ communityId: id.data, charter: body.data, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});


/**
 * The administration hierarchy is deliberately separate from Circle membership
 * roles. Bootstrap is an explicit operation by the active steward and does not
 * rewrite stewardship or the existing membership role.
 */
router.post("/communities/:id/admin-owner/bootstrap", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success || !z.object({}).strict().safeParse(req.body ?? {}).success) {
    res.status(400).json({ error: "Invalid Owner bootstrap request" });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const bootstrapped = await supabase.rpc<boolean>("bootstrap_community_owner_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_request_id: requestId,
    });
    if (bootstrapped !== true) {
      res.status(403).json({ error: "Only the active Circle steward can bootstrap the first Owner" });
      return;
    }
    res.status(201).json({ communityId: id.data, role: "owner", bootstrapped: true, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.get("/communities/:id/admins", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const rows = await supabase.rpc<CircleAdminAssignmentRow[]>("list_community_admin_assignments_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
    });
    if (!Array.isArray(rows) || rows.length > 100 || rows.some((row) =>
      !row || typeof row.user_id !== "string" ||
      !["owner", "co_owner", "admin", "moderator"].includes(row.admin_role) ||
      typeof row.membership_approval !== "boolean" ||
      typeof row.role_assignment !== "boolean" ||
      typeof row.content_moderation !== "boolean" ||
      typeof row.assigned_at !== "string" || !Number.isFinite(Date.parse(row.assigned_at))
    )) {
      handleUnavailable(res);
      return;
    }
    const ids = [...new Set(rows.map((row) => row.user_id))];
    const profiles = ids.length ? await supabase.get<{ id: string; username: string; display_name: string; avatar_url: string | null }>("profiles", {
      select: "id,username,display_name,avatar_url",
      filters: { id: inFilter(ids) },
      limit: ids.length,
    }) : [];
    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    const admins = rows.flatMap((row) => {
      const profile = byId.get(row.user_id);
      if (!profile?.username) return [];
      return [{
        username: profile.username,
        displayName: profile.display_name?.trim() || profile.username,
        avatarUrl: profile.avatar_url ?? undefined,
        role: row.admin_role,
        capabilities: {
          membershipApproval: row.membership_approval,
          roleAssignment: row.role_assignment,
          contentModeration: row.content_moderation,
        },
        assignedAt: Date.parse(row.assigned_at),
      }];
    });
    res.setHeader("Cache-Control", "no-store");
    const viewer = rows.find((row) => row.user_id === req.mappedUserId);
    res.json({
      admins,
      viewerRole: viewer?.admin_role ?? null,
      viewerCapabilities: viewer ? {
        membershipApproval: viewer.membership_approval,
        roleAssignment: viewer.role_assignment,
        contentModeration: viewer.content_moderation,
      } : null,
      source: "supabase",
    });
  } catch (error) {
    if (databaseErrorCode(error) === "42501") {
      res.status(403).json({ error: "Circle administration access required" });
      return;
    }
    handleUnavailable(res);
  }
});

router.post("/communities/:id/admins", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const body = AdminAssignmentSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle admin assignment", details: body.success ? undefined : body.error.flatten() });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${body.data.memberUsername.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Circle member not found" });
      return;
    }
    const changed = await supabase.rpc<boolean>("set_community_admin_assignment_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_target_user_id: target.id,
      p_admin_role: body.data.role,
      p_revoke: false,
      p_membership_approval: body.data.membershipApproval,
      p_role_assignment: body.data.roleAssignment,
      p_content_moderation: body.data.contentModeration,
      p_request_id: requestId,
    });
    if (changed !== true) {
      res.status(403).json({
        error: body.data.role === "admin"
          ? "Assignment denied: an active qualifying Top Poster badge and sufficient authority are required"
          : "Your Circle admin role does not permit this assignment",
      });
      return;
    }
    res.status(201).json({ communityId: id.data, username: target.username, role: body.data.role, assigned: true, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});

router.delete("/communities/:id/admins/:username", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  if (!id.success || !username.success) {
    res.status(400).json({ error: "Invalid Circle admin revocation" });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${username.data.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Circle member not found" });
      return;
    }
    const changed = await supabase.rpc<boolean>("set_community_admin_assignment_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_target_user_id: target.id,
      p_admin_role: null,
      p_revoke: true,
      p_membership_approval: false,
      p_role_assignment: false,
      p_content_moderation: false,
      p_request_id: requestId,
    });
    if (changed !== true) {
      res.status(403).json({ error: "Your Circle admin role does not permit this revocation" });
      return;
    }
    res.json({ communityId: id.data, username: target.username, revoked: true, source: "supabase" });
  } catch (error) {
    if (databaseErrorCode(error) === "22023") {
      res.status(400).json({ error: "An Owner cannot revoke their own protected assignment" });
      return;
    }
    handleUnavailable(res);
  }
});

router.post("/communities/:id/admin-owner/transfer", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = IdSchema.safeParse(req.params.id);
  const body = z.object({ memberUsername: UsernameSchema }).strict().safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Owner transfer request" });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${body.data.memberUsername.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Circle member not found" });
      return;
    }
    const transferred = await supabase.rpc<boolean>("transfer_community_owner_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_target_user_id: target.id,
      p_request_id: requestId,
    });
    if (transferred !== true) {
      res.status(403).json({ error: "Only the active Owner can transfer ownership to an active Circle member" });
      return;
    }
    res.json({ communityId: id.data, username: target.username, transferred: true, source: "supabase" });
  } catch {
    handleUnavailable(res);
  }
});


const ModerationReasonSchema = z.enum([
  "spam", "harassment", "safety", "off_topic", "repeated_disruption", "other",
]);
const BanInputSchema = z.object({
  reasonCode: ModerationReasonSchema,
  expiresAt: z.string().datetime().nullable(),
}).strict();
const RemoveMemberInputSchema = z.object({
  reasonCode: ModerationReasonSchema,
}).strict();

async function findCircleTarget(username: string, res: Response) {
  const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
    select: "id,username",
    filters: { username: `eq.${username.toLowerCase()}` },
  });
  if (!target) {
    res.status(404).json({ error: "Circle member not found" });
    return null;
  }
  return target;
}

function handleCircleLifecycleError(error: unknown, res: Response) {
  const code = databaseErrorCode(error);
  if (code === "23505") {
    res.status(409).json({ error: "This Circle action request ID was already used for a different operation.", code: "IDEMPOTENCY_CONFLICT" });
    return;
  }
  if (code === "22023") {
    res.status(400).json({ error: "Invalid Circle member lifecycle request", code: "INVALID_MEMBER_ACTION" });
    return;
  }
  if (code === "42501") {
    res.status(403).json({ error: "Circle moderation access required", code: "MODERATION_FORBIDDEN" });
    return;
  }
  handleUnavailable(res);
}

router.get("/communities/:id/bans", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      user_id: string; reason_code: string; created_at: string; expires_at: string | null; created_by: string | null;
    }>>("list_community_member_bans_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
    });
    if (!Array.isArray(rows) || rows.length > 100 || rows.some((row) =>
      !row || typeof row.user_id !== "string" ||
      !["spam", "harassment", "safety", "off_topic", "repeated_disruption", "other"].includes(row.reason_code) ||
      typeof row.created_at !== "string" || !Number.isFinite(Date.parse(row.created_at)) ||
      (row.expires_at !== null && (typeof row.expires_at !== "string" || !Number.isFinite(Date.parse(row.expires_at)))) ||
      (row.created_by !== null && typeof row.created_by !== "string")
    )) {
      handleUnavailable(res);
      return;
    }
    const profileIds = [...new Set(rows.flatMap((row) => [row.user_id, row.created_by].filter((value): value is string => typeof value === "string")))];
    const profiles = profileIds.length ? await supabase.get<{
      id: string; username: string; display_name: string;
    }>("profiles", {
      select: "id,username,display_name",
      filters: { id: inFilter(profileIds) },
      limit: profileIds.length,
    }) : [];
    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    const bans = rows.flatMap((row) => {
      const profile = byId.get(row.user_id);
      const actor = row.created_by ? byId.get(row.created_by) : undefined;
      if (!profile?.username) return [];
      return [{
        username: profile.username,
        displayName: profile.display_name?.trim() || profile.username,
        reasonCode: row.reason_code,
        createdAt: Date.parse(row.created_at),
        expiresAt: row.expires_at ? Date.parse(row.expires_at) : null,
        createdByUsername: actor?.username ?? "deleted_account",
      }];
    });
    res.json({ communityId: id.data, bans, source: "supabase" });
  } catch (error) {
    handleCircleLifecycleError(error, res);
  }
});

router.get("/communities/:id/moderation/audit", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      id: string; actor_id: string | null; target_user_id: string | null; action: string;
      reason_code: string | null; metadata: Record<string, unknown>; created_at: string;
    }>>("list_community_member_moderation_audit_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_limit: 50,
    });
    const allowedActions = ["membership_declined", "member_removed", "member_banned", "member_unbanned"];
    if (!Array.isArray(rows) || rows.length > 50 || rows.some((row) =>
      !row || typeof row.id !== "string" ||
      (row.actor_id !== null && typeof row.actor_id !== "string") ||
      (row.target_user_id !== null && typeof row.target_user_id !== "string") ||
      !allowedActions.includes(row.action) ||
      (row.reason_code !== null && !["spam", "harassment", "safety", "off_topic", "repeated_disruption", "other"].includes(row.reason_code)) ||
      !row.metadata || typeof row.metadata !== "object" || Array.isArray(row.metadata) ||
      typeof row.created_at !== "string" || !Number.isFinite(Date.parse(row.created_at))
    )) {
      handleUnavailable(res);
      return;
    }
    const profileIds = [...new Set(rows.flatMap((row) => [row.actor_id, row.target_user_id].filter((value): value is string => typeof value === "string")))];
    const profiles = profileIds.length ? await supabase.get<{
      id: string; username: string; display_name: string;
    }>("profiles", {
      select: "id,username,display_name",
      filters: { id: inFilter(profileIds) },
      limit: profileIds.length,
    }) : [];
    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    const events = rows.flatMap((row) => {
      const actor = row.actor_id ? byId.get(row.actor_id) : undefined;
      const target = row.target_user_id ? byId.get(row.target_user_id) : undefined;
      return [{
        id: row.id,
        actorUsername: actor?.username ?? "deleted_account",
        targetUsername: target?.username ?? "deleted_account",
        action: row.action,
        reasonCode: row.reason_code,
        metadata: row.metadata,
        createdAt: Date.parse(row.created_at),
      }];
    });
    res.json({ communityId: id.data, events, source: "supabase" });
  } catch (error) {
    handleCircleLifecycleError(error, res);
  }
});

router.post("/communities/:id/members/:username/decline", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  if (!id.success || !username.success || !z.object({}).strict().safeParse(req.body ?? {}).success) {
    res.status(400).json({ error: "Invalid membership decline request" });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await findCircleTarget(username.data, res);
    if (!target) return;
    const declined = await supabase.rpc<boolean>("decline_community_member_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
      p_request_id: requestId,
    });
    if (declined !== true) {
      res.status(403).json({ error: "Your Circle role cannot decline this pending membership request." });
      return;
    }
    res.json({ communityId: id.data, username: target.username, declined: true, source: "supabase" });
  } catch (error) {
    handleCircleLifecycleError(error, res);
  }
});

router.delete("/communities/:id/members/:username", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  const body = RemoveMemberInputSchema.safeParse(req.body);
  if (!id.success || !username.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle member removal request" });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await findCircleTarget(username.data, res);
    if (!target) return;
    const removed = await supabase.rpc<boolean>("remove_community_member_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
      p_reason_code: body.data.reasonCode,
      p_request_id: requestId,
    });
    if (removed !== true) {
      res.status(403).json({ error: "Your Circle role cannot remove this member. Protected administrators must be revoked separately first." });
      return;
    }
    res.json({ communityId: id.data, username: target.username, removed: true, source: "supabase" });
  } catch (error) {
    handleCircleLifecycleError(error, res);
  }
});

router.post("/communities/:id/members/:username/ban", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  const body = BanInputSchema.safeParse(req.body);
  if (!id.success || !username.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle member ban request", details: body.success ? undefined : body.error.flatten() });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await findCircleTarget(username.data, res);
    if (!target) return;
    const expiresAt = body.data.expiresAt;
    const expiryMs = expiresAt === null ? null : Date.parse(expiresAt);
    if (expiryMs !== null && (!Number.isFinite(expiryMs) ||
        expiryMs <= Date.now() || expiryMs > Date.now() + 365 * 24 * 60 * 60 * 1000)) {
      res.status(400).json({ error: "Ban expiry must be in the future and no more than 365 days away." });
      return;
    }
    const banned = await supabase.rpc<boolean>("ban_community_member_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
      p_reason_code: body.data.reasonCode,
      p_expires_at: expiresAt,
      p_request_id: requestId,
    });
    if (banned !== true) {
      res.status(403).json({ error: "Your Circle role cannot ban this member. Protected administrators cannot be banned through member moderation." });
      return;
    }
    res.json({
      communityId: id.data,
      username: target.username,
      banned: true,
      expiresAt,
      source: "supabase",
    });
  } catch (error) {
    handleCircleLifecycleError(error, res);
  }
});

router.delete("/communities/:id/bans/:username", requireSharedCircles, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const username = UsernameSchema.safeParse(req.params.username);
  if (!id.success || !username.success || !z.object({}).strict().safeParse(req.body ?? {}).success) {
    res.status(400).json({ error: "Invalid Circle unban request" });
    return;
  }
  const requestId = readIdempotencyKey(req, res);
  if (!requestId) return;
  try {
    const target = await findCircleTarget(username.data, res);
    if (!target) return;
    const unbanned = await supabase.rpc<boolean>("unban_community_member_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_member_id: target.id,
      p_request_id: requestId,
    });
    if (unbanned !== true) {
      res.status(403).json({ error: "Your Circle role cannot revoke this member ban." });
      return;
    }
    res.json({ communityId: id.data, username: target.username, unbanned: true, source: "supabase" });
  } catch (error) {
    handleCircleLifecycleError(error, res);
  }
});

// Circle invitation links are bearer credentials. Only the HMAC-derived
// token is returned at creation time; the database stores its SHA-256 hash.
router.post("/communities/:id/invitations/preview", requireSharedCircles, requireCircleInvitations, optionalAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const body = InvitationTokenBodySchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle invitation", code: "INVALID_INVITATION" });
    return;
  }
  try {
    let previewUserId: string | null = null;
    if (req.auth?.uid) {
      try {
        previewUserId = await lookupMappedIdentity(req.auth.uid);
      } catch {
        previewUserId = null;
      }
    }
    const rows = await supabase.rpc<CommunityInvitationPreviewRow[]>("preview_community_invitation_v1", {
      p_community_id: id.data,
      p_token_hash: hashCommunityInvitationToken(body.data.token),
      p_user_id: previewUserId,
    });
    const preview = Array.isArray(rows) ? rows[0] : undefined;
    if (!preview) {
      res.status(404).json({ error: "Invitation is invalid or no longer available", code: "INVITE_INVALID" });
      return;
    }
    res.json({
      community: {
        id: preview.community_id,
        name: preview.name,
        description: preview.description,
        icon: preview.icon ?? undefined,
        image: preview.image ?? undefined,
        memberCount: preview.member_count,
        privacy: preview.privacy,
      },
      expiresAt: preview.expires_at,
      maxUses: preview.max_uses,
      useCount: preview.use_count,
      source: "supabase",
    });
  } catch {
    handleUnavailable(res);
  }
});

router.post("/communities/:id/invitations", requireSharedCircles, requireCircleInvitations, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const body = CreateInvitationSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle invitation request", code: "INVALID_INVITATION" });
    return;
  }
  try {
    let targetUserId: string | null = null;
    if (body.data.targetUsername) {
      const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
        select: "id,username",
        filters: { username: `eq.${body.data.targetUsername.toLowerCase()}` },
      });
      if (!target?.id) {
        res.status(404).json({ error: "Invitation recipient not found", code: "INVITE_TARGET_NOT_FOUND" });
        return;
      }
      targetUserId = target.id;
    }

    let token: string;
    try {
      token = deriveCommunityInvitationToken(id.data, req.mappedUserId!, requestId);
    } catch {
      res.status(503).json({ error: "Circle invitation service is not configured", code: "INVITATIONS_UNAVAILABLE" });
      return;
    }
    const expiresAt = new Date(Date.now() + body.data.expiresInDays * 24 * 60 * 60 * 1000).toISOString();
    const requestFingerprint = createHash("sha256").update(JSON.stringify({
      communityId: id.data,
      targetUserId,
      maxUses: body.data.maxUses,
      expiresInDays: body.data.expiresInDays,
    }), "utf8").digest("hex");
    const rows = await supabase.rpc<CommunityInvitationCreateRow[]>("create_community_invitation_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_token_hash: hashCommunityInvitationToken(token),
      p_target_user_id: targetUserId,
      p_max_uses: body.data.maxUses,
      p_expires_at: expiresAt,
      p_request_id: requestId,
      p_request_fingerprint: requestFingerprint,
    });
    const invitation = Array.isArray(rows) ? rows[0] : undefined;
    if (!invitation) {
      handleUnavailable(res);
      return;
    }
    res.status(201).json({
      invitation: {
        id: invitation.invitation_id,
        expiresAt: invitation.expires_at,
        maxUses: invitation.max_uses,
        useCount: invitation.use_count,
        revokedAt: invitation.revoked_at,
        status: invitationStatus({
          expires_at: invitation.expires_at,
          max_uses: invitation.max_uses,
          use_count: invitation.use_count,
          revoked_at: invitation.revoked_at,
        }),
      },
      token,
      source: "supabase",
    });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "42501") {
      res.status(403).json({ error: "Circle invitation capability required", code: "INVITATION_FORBIDDEN" });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Invitation request conflicts with an earlier request", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }
    if (code === "P0002") {
      res.status(404).json({ error: "Circle not found", code: "CIRCLE_NOT_FOUND" });
      return;
    }
    handleUnavailable(res);
  }
});

router.get("/communities/:id/invitations", requireSharedCircles, requireCircleInvitations, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const rows = await supabase.rpc<CommunityInvitationRow[]>("list_community_invitations_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_limit: 50,
    });
    if (!Array.isArray(rows) || rows.length > 50) {
      handleUnavailable(res);
      return;
    }
    const profileIds = [...new Set(rows.flatMap((row) => [row.created_by, row.target_user_id]).filter((value): value is string => Boolean(value)))];
    const profiles = profileIds.length
      ? await supabase.get<{ id: string; username: string; display_name: string | null }>("profiles", {
          select: "id,username,display_name",
          filters: { id: inFilter(profileIds) },
          limit: profileIds.length,
        })
      : [];
    const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
    res.json({
      invitations: rows.map((row) => ({
        id: row.invitation_id,
        createdByUsername: row.created_by ? profileById.get(row.created_by)?.username ?? "deleted-member" : "deleted-member",
        targetUsername: row.target_user_id ? profileById.get(row.target_user_id)?.username ?? "deleted-member" : null,
        maxUses: row.max_uses,
        useCount: row.use_count,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        createdAt: row.created_at,
        status: invitationStatus(row),
      })),
      source: "supabase",
    });
  } catch (error) {
    if (databaseErrorCode(error) === "42501") {
      res.status(403).json({ error: "Circle invitation capability required", code: "INVITATION_FORBIDDEN" });
      return;
    }
    handleUnavailable(res);
  }
});

router.delete("/communities/:id/invitations/:invitationId", requireSharedCircles, requireCircleInvitations, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const invitationId = InvitationIdSchema.safeParse(req.params.invitationId);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !invitationId.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle invitation revocation", code: "INVALID_INVITATION" });
    return;
  }
  try {
    const revoked = await supabase.rpc<boolean>("revoke_community_invitation_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_invitation_id: invitationId.data,
      p_request_id: requestId,
    });
    if (!revoked) {
      res.status(404).json({ error: "Invitation not found", code: "INVITE_NOT_FOUND" });
      return;
    }
    res.json({ invitationId: invitationId.data, revoked: true, source: "supabase" });
  } catch (error) {
    if (databaseErrorCode(error) === "42501") {
      res.status(403).json({ error: "Circle invitation capability required", code: "INVITATION_FORBIDDEN" });
      return;
    }
    handleUnavailable(res);
  }
});

router.post("/communities/:id/invitations/accept", requireSharedCircles, requireCircleInvitations, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const body = InvitationTokenBodySchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle invitation acceptance", code: "INVALID_INVITATION" });
    return;
  }
  try {
    const status = await supabase.rpc<string>("accept_community_invitation_v1", {
      p_community_id: id.data,
      p_user_id: req.mappedUserId!,
      p_token_hash: hashCommunityInvitationToken(body.data.token),
      p_request_id: requestId,
    });
    if (status === "active" || status === "already_member") {
      res.status(200).json({
        communityId: id.data,
        joinStatus: "member",
        accepted: status === "active",
        alreadyMember: status === "already_member",
        source: "supabase",
      });
      return;
    }
    if (status === "already_accepted") {
      res.status(409).json({ error: "This invitation was already used by this account", code: "INVITE_ALREADY_USED" });
      return;
    }
    if (status === "not_eligible") {
      res.status(409).json({ error: "This account's previous Circle membership must be resolved before accepting an invitation", code: "INVITE_MEMBERSHIP_CONFLICT" });
      return;
    }
    if (status === "banned") {
      res.status(403).json({ error: "This invitation is not available to this account", code: "INVITE_INVALID" });
      return;
    }
    if (status === "invalid") {
      res.status(404).json({ error: "Invitation is invalid or no longer available", code: "INVITE_INVALID" });
      return;
    }
    handleUnavailable(res);
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "42501") {
      res.status(404).json({ error: "Circle invitations are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Invitation acceptance request conflicts with an earlier account request", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }
    handleUnavailable(res);
  }
});

// Circle Events are private to active Circle members. The database RPCs repeat
// membership checks and are executable only by the server service role.
router.get("/communities/:id/events", requireSharedCircles, requireCircleEvents, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const rows = await supabase.rpc<CommunityEventRow[]>("list_community_events_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_include_past: req.query.includePast === "true",
      p_limit: 50,
    });
    if (!Array.isArray(rows) || rows.length > 50) {
      handleUnavailable(res);
      return;
    }
    res.json({
      events: rows.map((row) => ({
        id: row.event_id,
        communityId: row.community_id,
        title: row.title,
        description: row.description,
        location: row.location,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        status: row.status,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        rsvpCounts: { going: row.going_count, interested: row.interested_count },
        viewerRsvp: row.viewer_rsvp,
        viewerCanManage: row.viewer_can_manage,
      })),
      source: "supabase",
    });
  } catch (error) {
    if (databaseErrorCode(error) === "42501") {
      res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
      return;
    }
    handleUnavailable(res);
  }
});

router.post("/communities/:id/events", requireSharedCircles, requireCircleEvents, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const body = CircleEventInputSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle event", code: "INVALID_EVENT" });
    return;
  }
  try {
    const requestFingerprint = createHash("sha256").update(JSON.stringify({
      communityId: id.data,
      title: body.data.title,
      description: body.data.description,
      location: body.data.location,
      startsAt: body.data.startsAt,
      endsAt: body.data.endsAt,
    }), "utf8").digest("hex");
    const rows = await supabase.rpc<CommunityEventWriteRow[]>("create_community_event_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_title: body.data.title,
      p_description: body.data.description,
      p_location: body.data.location,
      p_starts_at: body.data.startsAt,
      p_ends_at: body.data.endsAt,
      p_request_id: requestId,
      p_request_fingerprint: requestFingerprint,
    });
    const event = Array.isArray(rows) ? rows[0] : undefined;
    if (!event) {
      handleUnavailable(res);
      return;
    }
    res.status(201).json({
      event: {
        id: event.event_id,
        title: event.title,
        description: event.description,
        location: event.location,
        startsAt: event.starts_at,
        endsAt: event.ends_at,
        status: event.status,
        createdBy: event.created_by,
        createdAt: event.created_at,
        updatedAt: event.updated_at,
      },
      source: "supabase",
    });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "42501") {
      res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Event request conflicts with an earlier request", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }
    if (code === "P0002") {
      res.status(404).json({ error: "Circle not found", code: "CIRCLE_NOT_FOUND" });
      return;
    }
    if (code === "22023") {
      res.status(400).json({ error: "Event dates or details are invalid", code: "INVALID_EVENT" });
      return;
    }
    handleUnavailable(res);
  }
});

router.patch("/communities/:id/events/:eventId", requireSharedCircles, requireCircleEvents, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const eventId = EventIdSchema.safeParse(req.params.eventId);
  const body = CircleEventInputSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !eventId.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle event update", code: "INVALID_EVENT" });
    return;
  }
  try {
    const requestFingerprint = createHash("sha256").update(JSON.stringify({
      communityId: id.data,
      eventId: eventId.data,
      title: body.data.title,
      description: body.data.description,
      location: body.data.location,
      startsAt: body.data.startsAt,
      endsAt: body.data.endsAt,
    }), "utf8").digest("hex");
    const updated = await supabase.rpc<boolean>("update_community_event_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_event_id: eventId.data,
      p_title: body.data.title,
      p_description: body.data.description,
      p_location: body.data.location,
      p_starts_at: body.data.startsAt,
      p_ends_at: body.data.endsAt,
      p_request_id: requestId,
      p_request_fingerprint: requestFingerprint,
    });
    if (updated !== true) {
      res.status(403).json({ error: "Only the event creator or a Circle moderator can update this event", code: "EVENT_UPDATE_FORBIDDEN" });
      return;
    }
    res.json({ eventId: eventId.data, updated: true, source: "supabase" });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "42501") {
      res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Event request conflicts with an earlier request", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }
    if (code === "22023") {
      res.status(400).json({ error: "Event dates or details are invalid", code: "INVALID_EVENT" });
      return;
    }
    handleUnavailable(res);
  }
});

router.post("/communities/:id/events/:eventId/cancel", requireSharedCircles, requireCircleEvents, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const eventId = EventIdSchema.safeParse(req.params.eventId);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !eventId.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle event cancellation", code: "INVALID_EVENT" });
    return;
  }
  try {
    const requestFingerprint = createHash("sha256").update(JSON.stringify({
      communityId: id.data, eventId: eventId.data, action: "cancel",
    }), "utf8").digest("hex");
    const cancelled = await supabase.rpc<boolean>("cancel_community_event_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_event_id: eventId.data,
      p_request_id: requestId,
      p_request_fingerprint: requestFingerprint,
    });
    if (cancelled !== true) {
      res.status(403).json({ error: "Only the event creator or a Circle moderator can cancel this event", code: "EVENT_CANCEL_FORBIDDEN" });
      return;
    }
    res.json({ eventId: eventId.data, cancelled: true, source: "supabase" });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "42501") {
      res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Event request conflicts with an earlier request", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }
    handleUnavailable(res);
  }
});

router.put("/communities/:id/events/:eventId/rsvp", requireSharedCircles, requireCircleEvents, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = IdSchema.safeParse(req.params.id);
  const eventId = EventIdSchema.safeParse(req.params.eventId);
  const body = CircleEventRsvpSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !eventId.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle event RSVP", code: "INVALID_EVENT_RSVP" });
    return;
  }
  try {
    const requestFingerprint = createHash("sha256").update(JSON.stringify({
      communityId: id.data, eventId: eventId.data, status: body.data.status,
    }), "utf8").digest("hex");
    const status = await supabase.rpc<string>("set_community_event_rsvp_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_event_id: eventId.data,
      p_status: body.data.status,
      p_request_id: requestId,
      p_request_fingerprint: requestFingerprint,
    });
    if (status === "not_found") {
      res.status(404).json({ error: "Circle event not found", code: "EVENT_NOT_FOUND" });
      return;
    }
    if (status === "closed") {
      res.status(409).json({ error: "This event is closed for RSVPs", code: "EVENT_CLOSED" });
      return;
    }
    if (!["going", "interested", "not_going"].includes(status)) {
      handleUnavailable(res);
      return;
    }
    res.json({ eventId: eventId.data, status, source: "supabase" });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "42501") {
      res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "RSVP request conflicts with an earlier request", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }
    handleUnavailable(res);
  }
});

export default router;
