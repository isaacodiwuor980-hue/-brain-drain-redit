/**
 * Circle admin derivation helpers (Phase 4).
 *
 * Everything here is pure: the FB-equivalent group IA needs a *shape* for
 * Circle info / settings / roles / review queue / tags / badges / features,
 * and that shape depends only on the viewer's role and on whether shared
 * Circles are reachable. Keeping the decisions out of the React component
 * means the gating rules are unit-testable and cannot drift between the tab
 * list and the panels.
 *
 * Deliberate limits:
 *  - There is no friends graph, so privacy copy describes exactly what this
 *    product enforces (who may ask to join), not what we wish it enforced.
 *  - Tags come from a curated taxonomy, max 2 per Circle, so tag chips stay
 *    comparable across Circles instead of becoming free-form noise.
 *  - Only the existing membership/charter mutations are exposed elsewhere; the
 *    admin API gaps are named, never simulated.
 */

import type { RoomRole } from "./room-logic";
import { getRoomRole } from "./room-logic";
import type { SharedCircleMember } from "./api/communities";

export const MAX_CIRCLE_TAGS = 2;

/**
 * Curated taxonomy. Circles are comparable only when their tags come from a
 * shared vocabulary, so the editor offers these and nothing else.
 */
export const CURATED_CIRCLE_TAGS = [
  "accountability",
  "ai",
  "art",
  "books",
  "business",
  "career",
  "coding",
  "design",
  "education",
  "finance",
  "fitness",
  "gamedev",
  "health",
  "language",
  "music",
  "parenting",
  "philosophy",
  "productivity",
  "research",
  "science",
  "startups",
  "students",
  "writing",
] as const;

export type CircleAdminTabId =
  "info" | "dashboard" | "members" | "settings" | "tags" | "governance" | "badges" | "features";

export interface CircleAdminTab {
  id: CircleAdminTabId;
  label: string;
  /** Short line under the tab title, matching the reference IA. */
  description: string;
  /**
   * Non-empty when the viewer can see the tab but cannot use it yet. The reason
   * is shown instead of disabled controls that look functional.
   */
  lockedReason?: string;
}

export interface PrivacyExplanation {
  label: "Public" | "Approval required" | "Invite-only";
  summary: string;
  joinNote: string;
}

export function privacyExplanation(
  privacy: "public" | "restricted" | "private" | undefined,
): PrivacyExplanation {
  switch (privacy) {
    case "restricted":
      return {
        label: "Approval required",
        summary:
          "Anyone can find this Circle and ask to join. A steward or curator approves each request.",
        joinNote: "Join requests are reviewed by the Circle's steward or curators.",
      };
    case "private":
      return {
        label: "Invite-only",
        summary: "This Circle is not listed for joining. New members have to be invited.",
        joinNote: "Requests to join are not accepted while the Circle is invite-only.",
      };
    case "public":
    default:
      return {
        label: "Public",
        summary: "Anyone signed in to MindSpool can find this Circle and join it directly.",
        joinNote: "Joining is immediate — no approval step.",
      };
  }
}

/** Invite-only is offered only when the shared invitation release gate is visible to the client. */
export type EditableCirclePrivacy = "public" | "restricted" | "private";

/** Choices offered by Circle settings; private is omitted unless invitations are enabled. */
export function editableCirclePrivacies(includePrivate = false): Array<{
  value: EditableCirclePrivacy;
  label: string;
  detail: string;
}> {
  const choices: Array<{ value: EditableCirclePrivacy; label: string; detail: string }> = [
    {
      value: "public",
      label: privacyExplanation("public").label,
      detail: privacyExplanation("public").summary,
    },
    {
      value: "restricted",
      label: privacyExplanation("restricted").label,
      detail: privacyExplanation("restricted").summary,
    },
  ];
  if (includePrivate) {
    choices.push({
      value: "private",
      label: privacyExplanation("private").label,
      detail: privacyExplanation("private").summary,
    });
  }
  return choices;
}

/** Validate local privacy or shared privacy when the invitation release gate is enabled. */
export function validateCirclePrivacy(privacy: string, allowPrivate = false): string[] {
  if (privacy === "public" || privacy === "restricted" || (privacy === "private" && allowPrivate)) return [];
  return [
    "Choose Public or Approval required. Invite-only Circles require the secure invitation workflow to be enabled.",
  ];
}

export function circleRole(community: { role?: string; joinStatus?: string }): RoomRole | null {
  return getRoomRole(community);
}

export function canManageCircle(role: RoomRole | null): boolean {
  return role === "steward" || role === "curator";
}

/**
 * Tabs the viewer may open. Admin tools appear only for stewards and curators —
 * a member sees Circle info, badges and features, never a settings panel they
 * cannot use. When a manager lacks the specific permission (curator changing
 * settings, anyone changing tags on a shared Circle) the tab stays visible with
 * a written reason.
 */
export function circleAdminTabs({
  role,
  isShared,
  hasAdminAccess = false,
  adminRole = null,
}: {
  role: RoomRole | null;
  isShared: boolean;
  hasAdminAccess?: boolean;
  adminRole?: "owner" | "co_owner" | "admin" | "moderator" | null;
}): CircleAdminTab[] {
  const adminManager = adminRole === "owner" || adminRole === "co_owner";
  const manager = canManageCircle(role) || adminManager;
  const steward = role === "steward";
  const canEditSettings = steward || adminManager;
  const tabs: CircleAdminTab[] = [
    {
      id: "info",
      label: "Circle info",
      description: "What this Circle is, who can join, and what it publishes.",
    },
  ];

  if (manager) {
    // The reference group layout puts Admin tools above the member list: it is
    // the page a steward opens first.
    tabs.push({
      id: "dashboard",
      label: "Admin tools",
      description: "What needs a decision, and the tools to act on it.",
    });
    tabs.push({
      id: "members",
      label: "Members",
      description: "Everyone in this Circle, labelled with their role.",
      lockedReason: isShared
        ? undefined
        : "Member names can't be listed on this device. Shared Circles are disabled in this build.",
    });
    tabs.push({
      id: "settings",
      label: "Circle settings",
      description: "Basic info, charter, membership and discussion settings.",
      lockedReason: canEditSettings ? undefined : "Only the Circle steward can change these settings. Owner and Co-Owner access is granted through the separate administration hierarchy.",
    });
    tabs.push({
      id: "tags",
      label: "Tags",
      description: `Up to ${MAX_CIRCLE_TAGS} curated tags so members can find this Circle.`,
      lockedReason: canEditSettings ? undefined : "Only the Circle steward can change tags. Owner and Co-Owner access is granted through the separate administration hierarchy.",
    });
  } else if (role) {
    // Members see the People tab in the reference layout, read-only.
    tabs.push({
      id: "members",
      label: "Members",
      description: "Everyone in this Circle, labelled with their role.",
      lockedReason: isShared
        ? undefined
        : "Member names can't be listed on this device. Shared Circles are disabled in this build.",
    });
  }

  if (isShared && (steward || hasAdminAccess)) {
    tabs.push({
      id: "governance",
      label: "Administration",
      description: "Separate Owner, Co-Owner, Admin and Moderator assignments and permissions.",
    });
  }

  tabs.push({
    id: "badges",
    label: "Badges",
    description: "Badges are awarded by MindSpool, not assigned by admins.",
  });
  tabs.push({
    id: "features",
    label: "Add features",
    description: "Tools this Circle could have — none of them are live yet.",
  });
  return tabs;
}

export interface TagToggleResult {
  tags: string[];
  error?: string;
}

/** Add or remove one curated tag, enforcing the taxonomy and the 2-tag cap. */
export function toggleCircleTag(
  current: readonly string[] | undefined,
  tag: string,
): TagToggleResult {
  const tags = [...(current ?? [])];
  if (!(CURATED_CIRCLE_TAGS as readonly string[]).includes(tag)) {
    return { tags, error: "Choose a tag from the curated list." };
  }
  if (tags.includes(tag)) {
    return { tags: tags.filter((existing) => existing !== tag) };
  }
  if (tags.length >= MAX_CIRCLE_TAGS) {
    return { tags, error: `Remove a tag first — a Circle carries at most ${MAX_CIRCLE_TAGS}.` };
  }
  return { tags: [...tags, tag] };
}

/** Sanitise a stored list: curated only, de-duplicated, capped. */
export function normaliseCircleTags(input: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const raw of input ?? []) {
    const tag = raw.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    if (!(CURATED_CIRCLE_TAGS as readonly string[]).includes(tag)) continue;
    seen.add(tag);
    if (seen.size >= MAX_CIRCLE_TAGS) break;
  }
  return [...seen];
}

export function validateCircleDetails({
  name,
  description,
}: {
  name: string;
  description: string;
}): string[] {
  const issues: string[] = [];
  const trimmedName = name.trim();
  if (trimmedName.length < 3) issues.push("Circle name must be at least 3 characters.");
  if (trimmedName.length > 80) issues.push("Circle name must be 80 characters or fewer.");
  if (description.trim().length > 600) issues.push("Description must be 600 characters or fewer.");
  return issues;
}

export interface RolePresentation {
  label: string;
  /** What this role can actually do here. Never a promise the app does not keep. */
  capability: string;
  /** Tailwind classes for the label chip, matched to the Community page badges. */
  chipClass: string;
}

/**
 * One role vocabulary (blueprint §6.5), presented with the reference layout's
 * labels. The wording stays ours — "Steward" is this product's admin — and each
 * label carries the capability that role actually has, so a member is never
 * labelled with authority they do not hold.
 */
export const ROLE_PRESENTATION: Record<RoomRole, RolePresentation> = {
  steward: {
    label: "Steward",
    capability: "Admin: settings, roles, approvals",
    chipClass: "bg-purple-500/15 text-purple-600 dark:text-purple-400",
  },
  curator: {
    label: "Curator",
    capability: "Can approve join requests",
    chipClass: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  },
  contributor: {
    label: "Contributor",
    capability: "Can post and check in",
    chipClass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  },
  observer: {
    label: "Observer",
    capability: "Read-only member",
    chipClass: "bg-muted text-muted-foreground",
  },
};

const ROLE_ORDER: RoomRole[] = ["steward", "curator", "contributor", "observer"];

/** Initials for an avatar placeholder. Shared so every member surface matches. */
export function memberInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function rolePresentation(role: string | null | undefined): RolePresentation {
  if (role === "steward" || role === "curator" || role === "contributor" || role === "observer") {
    return ROLE_PRESENTATION[role];
  }
  return {
    label: "Member",
    capability: "Role not recorded yet",
    chipClass: "bg-muted text-muted-foreground",
  };
}

export interface LabelledMemberGroup {
  role: RoomRole;
  presentation: RolePresentation;
  members: SharedCircleMember[];
}

function memberRole(member: SharedCircleMember): RoomRole {
  const role = member.role;
  return role === "steward" || role === "curator" || role === "contributor" || role === "observer"
    ? role
    : "contributor";
}

/**
 * Group active members by role, highest authority first, so the member list
 * reads like the reference "People" page. Pending requests are excluded — they
 * belong to the review queue, not the member list.
 */
export function labelledMemberGroups(
  members: readonly SharedCircleMember[],
): LabelledMemberGroup[] {
  const active = members.filter((member) => member.membershipStatus === "active");
  return ROLE_ORDER.flatMap((role) => {
    const belonging = active.filter((member) => memberRole(member) === role);
    if (belonging.length === 0) return [];
    return [{ role, presentation: ROLE_PRESENTATION[role], members: belonging }];
  });
}

export interface CircleDashboardCounts {
  members: number;
  pending: number;
  stewards: number;
  curators: number;
  contributors: number;
  observers: number;
}

export function dashboardCounts(members: readonly SharedCircleMember[]): CircleDashboardCounts {
  const counts: CircleDashboardCounts = {
    members: 0,
    pending: 0,
    stewards: 0,
    curators: 0,
    contributors: 0,
    observers: 0,
  };
  for (const member of members) {
    if (member.membershipStatus === "pending") {
      counts.pending += 1;
      continue;
    }
    counts.members += 1;
    const role = memberRole(member);
    counts[`${role}s` as "stewards" | "curators" | "contributors" | "observers"] += 1;
  }
  return counts;
}

/**
 * Counters the reference admin dashboard shows that this product cannot know.
 * Listed once here so every surface gives the same reason, and so nothing can
 * quietly start rendering an invented number.
 */
export const UNAVAILABLE_ADMIN_COUNTERS: Array<{ label: string; reason: string }> = [
  {
    label: "Reported content",
    reason: "Post reporting is gate-frozen, so no reports exist to count.",
  },
  {
    label: "Moderation alerts",
    reason: "There is no moderation service to raise alerts yet.",
  },
  {
    label: "Potential spam",
    reason: "Spam detection is not implemented, so this number would be invented.",
  },
  {
    label: "Scheduled posts",
    reason: "Circles cannot schedule posts yet, so nothing is queued.",
  },
];

export interface ReviewQueue {
  pending: SharedCircleMember[];
  active: SharedCircleMember[];
}

export function reviewQueue(members: readonly SharedCircleMember[]): ReviewQueue {
  return {
    pending: members.filter((member) => member.membershipStatus === "pending"),
    active: members.filter((member) => member.membershipStatus === "active"),
  };
}
