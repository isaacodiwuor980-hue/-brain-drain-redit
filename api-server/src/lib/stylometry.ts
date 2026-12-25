/**
 * Stylometry EMA recorder — the write-side half of mutual matching.
 *
 * On every bio/post/comment write the API distils the text into the
 * 4-float communication vector (pure string math, zero AI cost) and blends
 * it into profiles.comm_vector with an exponential moving average
 * (α = 0.2): a new sample moves the stored vector 20 % toward itself, so
 * the profile tracks genuine style drift without swinging on one message.
 *
 * Gating: this helper checks source, environment and database release flags,
 * then requires the user's explicit mutual_match_opt_in consent. It runs
 * only when matching is released, so ordinary writes pay no extra query cost.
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

/**
 * Records one stylometry sample for `userId`. No-ops when the feature is
 * gated off or the text is too short to yield a stable signal. Never throws.
 */
export async function recordStylometry(userId: string, text: string): Promise<void> {
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) return;
  try {
    const incoming = computeCommunicationVector(text);
    if (!incoming) return;

    const releaseFlag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.mutual_match_v1", enabled: "eq.true" },
    });
    if (releaseFlag?.enabled !== true) return;
    // The RPC checks consent inside the same UPDATE that writes the EMA.
    // A concurrent opt-out therefore cannot be followed by a stale signal write.
    await supabase.rpc<boolean>("record_mutual_match_comm_vector_v1", {
      p_uid: userId,
      p_sample: incoming,
      p_alpha: 0.2,
    });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) },
      "Stylometry update failed");
  }
}
