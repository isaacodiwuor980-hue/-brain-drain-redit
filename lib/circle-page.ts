import type { Community } from "@/lib/types";
import { memberInitials, privacyExplanation } from "@/lib/circle-admin";

/**
 * Pure presentation helpers for the Circle page (the group-style surface).
 *
 * Keeping the tab list, the about rows and the "cannot do this yet" copy here
 * means the page stays layout-only and every claim it makes is testable without
 * rendering React.
 */

export type CirclePageTabId = "discussion" | "events" | "people" | "about" | "files";

export interface CirclePageTab {
  id: CirclePageTabId;
  label: string;
}

/** Reference group tab order; the real tabs first, the honest gap last. */
export const CIRCLE_PAGE_TABS: readonly CirclePageTab[] = [
  { id: "discussion", label: "Discussion" },
  { id: "events", label: "Events" },
  { id: "people", label: "People" },
  { id: "about", label: "About" },
  { id: "files", label: "Files" },
];

export const CIRCLE_DISCUSSION_EMPTY =
  "No posts yet. Anything you post here stays on this device and is not visible to other members.";

export const CIRCLE_LOCAL_PEOPLE_NOTICE =
  "This Circle records member names on this device only. Roles are stored only when shared Circles are enabled, so nobody is given a role label here.";

export const CIRCLE_SHARED_PEOPLE_NOTICE =
  "Members are grouped by the role the server records. Pending requests stay in Admin tools until a steward or curator approves them.";

export interface CirclePerson {
  name: string;
  initials: string;
}

/**
 * People list for a device-only Circle: the stored `memberNames`, trimmed,
 * de-duplicated case-insensitively and in stored order. No role is invented.
 */
export function circlePeopleFallback(names: readonly string[] | undefined): CirclePerson[] {
  const seen = new Set<string>();
  const people: CirclePerson[] = [];
  for (const raw of names ?? []) {
    const name = raw.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    people.push({ name, initials: memberInitials(name) });
  }
  return people;
}

export interface CircleAboutRow {
  label: string;
  value: string;
}

/** About panel rows, in the order the reference group About tab lists them. */
export function circleAboutRows(community: Community | undefined): CircleAboutRow[] {
  if (!community) return [];
  const rows: CircleAboutRow[] = [
    { label: "Privacy", value: privacyExplanation(community.privacy).label },
    {
      label: "Members",
      value: `${community.memberCount.toLocaleString()} ${community.memberCount === 1 ? "member" : "members"}`,
    },
  ];
  if (community.category?.trim())
    rows.push({ label: "Category", value: community.category.trim() });
  if (community.language?.trim())
    rows.push({ label: "Language", value: community.language.trim() });
  if (community.location?.trim())
    rows.push({ label: "Location", value: community.location.trim() });
  // Internal ids (guest or account ids) are not names, so they are not shown.
  if (community.createdBy?.trim() && !/^(guest|user)[-_]|^[0-9a-f-]{20,}$/i.test(community.createdBy.trim()))
    rows.push({ label: "Created by", value: community.createdBy });
  return rows;
}

export interface UnavailableFeature {
  label: string;
  reason: string;
}

/**
 * Group features the reference product shows that this build cannot back with
 * stored data. Each one states why, and none of them renders a control.
 */
export const CIRCLE_PAGE_UNAVAILABLE: readonly UnavailableFeature[] = [
  {
    label: "Files",
    reason:
      "Circles have no file store. Uploads would need new storage, quotas and access rules, so nothing can be listed here.",
  },
  {
    label: "Photos",
    reason:
      "There is no per-Circle photo collection; images attached to posts are not indexed by Circle.",
  },
  {
    label: "Activity log",
    reason:
      "Circle activity is not recorded on the server yet, so an honest log cannot be reconstructed.",
  },
];

/** The reason shown inside the Files tab, which exists only to state the gap. */
export function circleFilesUnavailable(): UnavailableFeature {
  return CIRCLE_PAGE_UNAVAILABLE[0];
}
