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
  "info" | "settings" | "roles" | "review" | "tags" | "badges" | "features";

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

/** Privacy values the app can change today. `private` is excluded on purpose. */
export type EditableCirclePrivacy = "public" | "restricted";

/**
 * Choices offered by Circle settings. `private` is never offered: invite-only
 * access needs a verified invitation workflow, and the server rejects it too, so
 * showing it would be a control that cannot work.
 */
export function editableCirclePrivacies(): Array<{
  value: EditableCirclePrivacy;
  label: string;
  detail: string;
}> {
  return [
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
}

/**
 * Non-empty when a privacy value cannot be stored. Both write paths (local
 * IndexedDB and the gated shared endpoint) accept exactly these two values.
 */
export function validateCirclePrivacy(privacy: string): string[] {
  if (privacy === "public" || privacy === "restricted") return [];
  return [
    "Invite-only Circles need a verified invitation workflow, so privacy can only be Public or Approval required.",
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
}: {
  role: RoomRole | null;
  isShared: boolean;
}): CircleAdminTab[] {
  const manager = canManageCircle(role);
  const steward = role === "steward";
  const tabs: CircleAdminTab[] = [
    {
      id: "info",
      label: "Circle info",
      description: "What this Circle is, who can join, and what it publishes.",
    },
  ];

  if (manager) {
    tabs.push({
      id: "settings",
      label: "Circle settings",
      description: "Basic info, charter, membership and discussion settings.",
      lockedReason: steward ? undefined : "Only the Circle steward can change these settings.",
    });
    tabs.push({
      id: "roles",
      label: "Roles",
      description: "Who holds which role, and how roles change.",
    });
    tabs.push({
      id: "review",
      label: "Review queue",
      description: "Join requests waiting for a decision.",
      lockedReason: isShared
        ? undefined
        : "Join requests can't be listed on this device. Shared Circles are disabled in this build.",
    });
    tabs.push({
      id: "tags",
      label: "Tags",
      description: `Up to ${MAX_CIRCLE_TAGS} curated tags so members can find this Circle.`,
      lockedReason: steward ? undefined : "Only the Circle steward can change tags.",
    });
  } else if (role) {
    tabs.push({
      id: "roles",
      label: "Roles",
      description: "Who holds which role, and how roles change.",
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
