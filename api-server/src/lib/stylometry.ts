/**
 * Stylometry EMA recorder — the write-side half of mutual matching.
 *
 * On every bio/post/comment write the API distils the text into the
 * 4-float communication vector (pure string math, zero AI cost) and blends
 * it into profiles.comm_vector with an exponential moving average
 * (α = 0.2): a new sample moves the stored vector 20 % toward itself, so
 * the profile tracks genuine style drift without swinging on one message.
 *
 * Gating: this helper checks only the two in-memory gates (source approval
 * + environment flag). The database flag (mutual_match_v1) is deliberately
 * NOT read here — it would add a round trip to every post/comment write,
 * and it is already enforced on the read paths (the daily-matches routes)
 * where the signals are consumed. When the read gates open without the
 * write gates, matches simply run on neutral vectors until this helper
 * starts recording.
 *
 * Failure policy: stylometry is derived data. A failed update must never
 * fail the user's write, so every path is swallowed and logged.
 */

import { computeCommunicationVector, emaUpdate } from "../../../lib/mutual-match/communication";
import { CONTENT_RELEASE_GATES } from "./content-release-gates";
import { config } from "./config";
import { logger } from "./logger";
import { supabase } from "./supabase";

/**
 * Coerces a stored comm_vector (PostgREST may hand back numeric strings)
 * into a clean 4-float array in [0,1]. Anything malformed → null, which
 * the EMA treats as "no stored signal yet" (adopt the incoming sample).
 */
export function normalizeCommVector(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const floats = value.map((entry) =>
    typeof entry === "string" ? Number(entry) : entry,
  );
  if (!floats.every((entry) => Number.isFinite(entry) && entry >= 0 && entry <= 1)) {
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

    const row = await supabase.getOne<{ comm_vector: unknown; mutual_match_opt_in: boolean }>("profiles", {
      select: "comm_vector,mutual_match_opt_in",
      filters: { id: "eq." + userId },
    });
    if (!row) return; // profile row missing — activity/profile endpoints surface it.

    const previous = normalizeCommVector(row.comm_vector);
    await supabase.update(
      "profiles",
      { id: userId },
      { comm_vector: emaUpdate(previous, incoming) },
    );
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) },
      "Stylometry update failed");
  }
}
