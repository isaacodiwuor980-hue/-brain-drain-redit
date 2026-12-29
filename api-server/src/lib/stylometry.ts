/**
 * Stylometry EMA recorder — the write-side half of mutual matching.
 *
 * Only public profile bio edits and public non-Circle posts/comments may
 * contribute. Private posts, Circle content and messages are excluded.
 * Communication vectors are derived with local string math (no AI call).
 *
 * The database RPC performs the EMA and checks explicit consent in the same
 * row update. A concurrent opt-out therefore cannot be followed by a stale
 * signal write.
 *
 * Failure policy: stylometry is derived data. A failed update must never
 * fail the user's write, so every path is swallowed and logged.
 */

import { computeCommunicationVector } from "../../../lib/mutual-match/communication";
import { CONTENT_RELEASE_GATES } from "./content-release-gates";
import { config } from "./config";
import { logger } from "./logger";
import { supabase } from "./supabase";

export function normalizeCommVector(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const floats = value.map((entry) => typeof entry === "string" ? Number(entry) : entry);
  if (!floats.every((entry) => typeof entry === "number" && Number.isFinite(entry) && entry >= 0 && entry <= 1)) {
    return null;
  }
  return floats;
}

async function matchingReleaseEnabled(): Promise<boolean> {
  const releaseFlag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
    select: "enabled",
    filters: { name: "eq.mutual_match_v1", enabled: "eq.true" },
  });
  return releaseFlag?.enabled === true;
}

async function writeCommunicationSample(userId: string, incoming: number[]): Promise<void> {
  await supabase.rpc<boolean>("record_mutual_match_comm_vector_v1", {
    p_uid: userId,
    p_sample: incoming,
    p_alpha: 0.2,
  });
}

/** Records a sample from a public profile bio or public post. */
export async function recordStylometry(userId: string, text: string): Promise<void> {
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) return;
  try {
    const incoming = computeCommunicationVector(text);
    if (!incoming || !(await matchingReleaseEnabled())) return;
    await writeCommunicationSample(userId, incoming);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, "Stylometry update failed");
  }
}

/**
 * Records a comment sample only when its parent is a public non-Circle post.
 * Visibility and Circle association are resolved server-side, never trusted
 * from request payloads.
 */
export async function recordPublicCommentStylometry(
  userId: string,
  postId: string,
  text: string,
): Promise<void> {
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) return;
  try {
    const incoming = computeCommunicationVector(text);
    if (!incoming || !(await matchingReleaseEnabled())) return;
    const parentPost = await supabase.getOne<{ visibility: string; community_id: string | null }>("posts", {
      select: "visibility,community_id",
      filters: { id: "eq." + postId },
    });
    if (parentPost?.visibility !== "public" || parentPost.community_id !== null) return;
    await writeCommunicationSample(userId, incoming);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, "Public-comment stylometry update failed");
  }
}
