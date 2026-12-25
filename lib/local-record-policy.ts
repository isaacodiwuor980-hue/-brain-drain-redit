import type { Brain, Node, Post, SkillEntry, SkillStep } from "./types";
import type { RealtimeSession } from "./extension-types";
import { isVisibleLocalBrain } from "./local-brain-visibility";

export type StoredBrain = Brain & { __cloudMetadataOnly?: boolean };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512;
}

function hasOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

/** Basic shape checks keep corrupt IndexedDB rows from becoming authorization evidence. */
export function isStoredBrain(value: unknown): value is StoredBrain {
  if (!isObject(value) || !isId(value.id) || typeof value.title !== "string") return false;
  return hasOptionalString(value.localOwnerId) &&
    (value.__cloudMetadataOnly === undefined || typeof value.__cloudMetadataOnly === "boolean");
}

export function isStoredNode(value: unknown): value is Node {
  if (!isObject(value) || !isId(value.id) || !isId(value.brain_id)) return false;
  return (value.node_type === "question" || value.node_type === "outcome") &&
    hasOptionalString(value.localOwnerId);
}

export function isStoredPost(value: unknown): value is Post {
  if (!isObject(value) || !isId(value.id) || typeof value.userId !== "string" ||
      typeof value.content !== "string" || typeof value.createdAt !== "number" ||
      !Number.isFinite(value.createdAt)) return false;
  return hasOptionalString(value.localOwnerId) &&
    (value.localOnly === undefined || typeof value.localOnly === "boolean") &&
    (value.audience === undefined || value.audience === "private" || value.audience === "public" || value.audience === "circle");
}

function isSkillStep(value: unknown): value is SkillStep {
  if (!isObject(value) || typeof value.order !== "number" ||
      !Number.isSafeInteger(value.order) || value.order < 1 || typeof value.action !== "string" ||
      value.action.length > 10_000 || typeof value.why !== "string" ||
      value.why.length > 10_000) return false;
  const optionalStrings = ["tool", "errorIfSkipped", "yesOutcome", "noOutcome"] as const;
  if (optionalStrings.some((key) =>
    value[key] !== undefined && (typeof value[key] !== "string" || (value[key] as string).length > 10_000))) {
    return false;
  }
  return value.keywords === undefined ||
    (Array.isArray(value.keywords) && value.keywords.length <= 50 &&
      value.keywords.every((word) => typeof word === "string" && word.length <= 200));
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Cached realtime rows are authorization evidence only when their shape is valid. */
export function isStoredRealtimeSession(value: unknown): value is RealtimeSession {
  if (!isObject(value) || typeof value.id !== "string" || !value.id ||
      typeof value.hostUserId !== "string" || !value.hostUserId ||
      typeof value.title !== "string" || typeof value.brainId !== "string" ||
      !["waiting", "active", "concluded"].includes(value.status as string) ||
      typeof value.activeNodeId !== "string" || !isFiniteNumber(value.createdAt) ||
      !isFiniteNumber(value.updatedAt) || !isObject(value.participants)) return false;
  const participantsValid = Object.entries(value.participants).every(([key, participant]) =>
    isObject(participant) && participant.userId === key &&
    typeof participant.displayName === "string" &&
    ["host", "contributor", "spectator"].includes(participant.role as string) &&
    isFiniteNumber(participant.joinedAt) &&
    (participant.canSpeak === undefined || typeof participant.canSpeak === "boolean") &&
    (participant.isMuted === undefined || typeof participant.isMuted === "boolean"));
  const messagesValid = value.chatMessages === undefined ||
    (Array.isArray(value.chatMessages) && value.chatMessages.every((message) =>
      isObject(message) && typeof message.id === "string" &&
      typeof message.senderId === "string" && typeof message.senderName === "string" &&
      typeof message.content === "string" && isFiniteNumber(message.createdAt) &&
      (message.isSystem === undefined || typeof message.isSystem === "boolean")));
  return participantsValid && messagesValid;
}

export function isOwnedLocalSkill(value: unknown, ownerId: string | null | undefined): value is SkillEntry {
  if (!hasLocalOwner(ownerId) || !isObject(value) || !isId(value.id) ||
      !isId(value.localOwnerId) || value.localOwnerId !== ownerId ||
      typeof value.title !== "string" || value.title.length === 0 ||
      typeof value.domain !== "string" || typeof value.version !== "string" ||
      value.version.length === 0 || typeof value.authorName !== "string" ||
      !["private", "in_review", "published"].includes(value.status as string) ||
      typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt) ||
      !isOptionalFiniteNumber(value.year) ||
      !isOptionalFiniteNumber(value.authorYearsExperience) ||
      !isOptionalFiniteNumber(value.publishedAt) ||
      !Array.isArray(value.steps) || value.steps.length > 100 ||
      !value.steps.every(isSkillStep)) return false;
  return ["make", "model", "part", "sourceBrainId", "reviewerId"].every((key) =>
    value[key] === undefined || typeof value[key] === "string");
}

export function hasLocalOwner(ownerId: string | null | undefined): ownerId is string {
  return isId(ownerId);
}

/** Only an explicit, non-cloud-metadata record owned by this account is local editable data. */
export function isOwnedLocalBrain(brain: StoredBrain, ownerId: string | null | undefined): boolean {
  return isStoredBrain(brain) && hasLocalOwner(ownerId) &&
    brain.localOwnerId === ownerId &&
    brain.__cloudMetadataOnly !== true &&
    isVisibleLocalBrain(brain);
}

export function isOwnedLocalNode(
  node: Node,
  ownerId: string | null | undefined,
  brainId?: string,
): boolean {
  return isStoredNode(node) && hasLocalOwner(ownerId) &&
    node.localOwnerId === ownerId &&
    (!brainId || node.brain_id === brainId);
}

export function isOwnedLocalPost(post: Post, ownerId: string | null | undefined): boolean {
  return isStoredPost(post) && hasLocalOwner(ownerId) && post.localOwnerId === ownerId;
}

/**
 * A public audience is explicit evidence for a cached post, but it is not a
 * reason to rewrite another account's local record. Device-only drafts and
 * legacy rows without an explicit audience remain private.
 */
export function isExplicitlyPublicCachedPost(post: Post): boolean {
  return isStoredPost(post) && post.audience === "public" && post.localOnly !== true;
}

/** Reads may use an owned record or an explicitly public, non-draft cache row. */
export function canReadCachedPost(post: Post, ownerId: string | null | undefined): boolean {
  return isOwnedLocalPost(post, ownerId) || isExplicitlyPublicCachedPost(post);
}

/** Local persistent reaction writes require an owned record, never a foreign cache row. */
export function canMutateCachedPostLocally(post: Post, ownerId: string | null | undefined): boolean {
  return isOwnedLocalPost(post, ownerId);
}
