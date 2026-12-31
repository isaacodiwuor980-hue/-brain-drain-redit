/**
 * Stylometry EMA recorder — the write-side half of mutual matching.
 *
 * Only public profile bio edits and public non-Circle posts/comments may
 * contribute. Private posts, Circle content and messages are excluded.
 * Communication vectors are derived with local string math (no AI call).
 *
 * Consent enforcement: checks source, environment and database release flags,
 * reads `mutual_match_opt_in`, and writes with `{ id, mutual_match_opt_in: "true" }`
 * so a concurrent opt-out prevents the write on the same PostgREST PATCH
 * without requiring unapplied SQL RPCs on Primary.
 *
 * Failure policy: stylometry is derived data. A failed update must never
 * fail the user's write, so every path is swallowed and logged.
 */

import { computeCommunicationVector, emaUpdate } from "../../../lib/mutual-match/communication";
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
  const row = await supabase.getOne<{ comm_vector: unknown; mutual_match_opt_in: boolean }>("profiles", {
    select: "comm_vector,mutual_match_opt_in",
    filters: { id: "eq." + userId },
  });
  // is_discoverable is public search visibility, not consent to derived
  // communication analysis. Collect only after explicit mutual_match_opt_in.
  if (!row || row.mutual_match_opt_in !== true) return;

  const previous = normalizeCommVector(row.comm_vector);
  await supabase.update(
    "profiles",
    { id: userId, mutual_match_opt_in: "true" },
    { comm_vector: emaUpdate(previous, incoming) },
  );
}

/** Records a sample from a public profile bio or public non-Circle post. */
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
