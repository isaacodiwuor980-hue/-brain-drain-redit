/**
 * Stylometry EMA recorder — the write-side half of mutual matching.
 *
 * On an opted-in account's public bio edit or public post/comment write, the
 * API distils the text into a four-float communication vector (pure string
 * math, zero AI cost) and blends it into profiles.comm_vector with an EMA
 * (α = 0.2): a new sample moves the stored vector 20 % toward itself, so
 * the profile tracks genuine style drift without swinging on one message.
 *
 * Gating: source, environment and database release flags are checked first.
 * The atomic SQL write then requires explicit per-account mutual_match_opt_in.
 * Private posts, Circle posts/comments and messages are never analysed.
 *
 * Failure policy: stylometry is derived data. A failed update must never
 * fail the user's write, so every path is swallowed and logged.
 */

import { computeCommunicationVector } from "../../../lib/mutual-match/communication";
import { CONTENT_RELEASE_GATES } from "./content-release-gates";
import { config } from "./config";
import { logger } from "./logger";
import { supabase } from "./supabase";

/**
 * Coerces a stored communication vector (PostgREST may return numeric strings)
 * into a clean four-float array in [0,1].
 */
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
  // The RPC checks consent inside the same UPDATE that writes the EMA.
  // A concurrent opt-out therefore cannot be followed by a stale signal write.
  await supabase.rpc<boolean>("record_mutual_match_comm_vector_v1", {
    p_uid: userId,
    p_sample: incoming,
    p_alpha: 0.2,
  });
}

/**
 * Records a sample from a public profile bio or public post. Private posts,
 * Circle posts and messages must never be passed to this helper.
 */
export async function recordStylometry(userId: string, text: string): Promise<void> {
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) return;
  try {
    const incoming = computeCommunicationVector(text);
    if (!incoming) return;
    if (!(await matchingReleaseEnabled())) return;
    await writeCommunicationSample(userId, incoming);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) },
      "Stylometry update failed");
  }
}

/**
 * Records a comment sample only after resolving the parent post's visibility
 * server-side. No client-supplied audience is trusted for this decision.
 */
export async function recordPublicCommentStylometry(
  userId: string,
  postId: string,
  text: string,
): Promise<void> {
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) return;
  try {
    const incoming = computeCommunicationVector(text);
    if (!incoming) return;
    if (!(await matchingReleaseEnabled())) return;
    const parentPost = await supabase.getOne<{ visibility: string }>("posts", {
      select: "visibility",
      filters: { id: "eq." + postId },
    });
    if (parentPost?.visibility !== "public") return;
    await writeCommunicationSample(userId, incoming);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) },
      "Public-comment stylometry update failed");
  }
}
