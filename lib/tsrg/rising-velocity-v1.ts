/**
 * Pure TSRG measured rising-velocity primitive (P1 #3).
 *
 * Computes bounded time-decayed engagement velocity across distinct verified
 * participants (maximum one contribution per actor per post) so single-author
 * comment/repost bursts cannot game the Rising bucket.
 */

export interface VelocityEngagementEvent {
  actorId: string;
  kind: "comment" | "vote" | "repost";
  occurredAtMs: number;
}

export interface RisingVelocityInput {
  postId: string;
  authorId: string;
  postCreatedAtMs: number;
  nowMs: number;
  events: readonly VelocityEngagementEvent[];
  /** Lookback window for rising signals (default 6 hours). */
  windowMs?: number;
  /** Exponential half-life inside the window (default 90 minutes). */
  halfLifeMs?: number;
  /** Minimum distinct verified actors before Rising qualifies. */
  minUniqueActors?: number;
  /** Saturation denominator mapping decayed actor velocity onto [0, 1]. */
  saturationVelocity?: number;
}

export interface RisingVelocityResult {
  postId: string;
  uniqueActorCount: number;
  risingQualified: boolean;
  risingScore: number | null;
}

const KIND_WEIGHT: Record<VelocityEngagementEvent["kind"], number> = {
  vote: 1.0,
  comment: 1.25,
  repost: 0.75,
};

const DEFAULT_WINDOW_MS = 6 * 60 * 60 * 1000;
const DEFAULT_HALF_LIFE_MS = 90 * 60 * 1000;
const DEFAULT_MIN_UNIQUE_ACTORS = 2;
const DEFAULT_SATURATION_VELOCITY = 12;

export function computeRisingVelocity(input: RisingVelocityInput): RisingVelocityResult {
  if (
    !input.postId?.trim() ||
    !input.authorId?.trim() ||
    !Number.isFinite(input.postCreatedAtMs) ||
    !Number.isFinite(input.nowMs) ||
    input.nowMs < input.postCreatedAtMs
  ) {
    throw new RangeError("Invalid rising velocity input");
  }

  const windowMs = input.windowMs ?? DEFAULT_WINDOW_MS;
  const halfLifeMs = input.halfLifeMs ?? DEFAULT_HALF_LIFE_MS;
  const minUniqueActors = input.minUniqueActors ?? DEFAULT_MIN_UNIQUE_ACTORS;
  const saturationVelocity = input.saturationVelocity ?? DEFAULT_SATURATION_VELOCITY;

  if (
    !Number.isFinite(windowMs) || windowMs <= 0 ||
    !Number.isFinite(halfLifeMs) || halfLifeMs <= 0 ||
    !Number.isInteger(minUniqueActors) || minUniqueActors < 1 ||
    !Number.isFinite(saturationVelocity) || saturationVelocity <= 0
  ) {
    throw new RangeError("Invalid rising velocity bounds");
  }

  const windowStart = Math.max(input.postCreatedAtMs, input.nowMs - windowMs);
  const strongestByActor = new Map<string, number>();

  for (const event of input.events) {
    if (
      !event ||
      !event.actorId?.trim() ||
      !Object.prototype.hasOwnProperty.call(KIND_WEIGHT, event.kind) ||
      !Number.isFinite(event.occurredAtMs) ||
      event.occurredAtMs > input.nowMs
    ) {
      throw new RangeError("Invalid velocity event");
    }
    if (event.actorId === input.authorId || event.occurredAtMs < windowStart) {
      continue;
    }
    const ageMs = input.nowMs - event.occurredAtMs;
    const decayed = KIND_WEIGHT[event.kind] * Math.pow(0.5, ageMs / halfLifeMs);
    const existing = strongestByActor.get(event.actorId) ?? 0;
    if (decayed > existing) {
      strongestByActor.set(event.actorId, decayed);
    }
  }

  const uniqueActorCount = strongestByActor.size;
  if (uniqueActorCount < minUniqueActors) {
    return {
      postId: input.postId,
      uniqueActorCount,
      risingQualified: false,
      risingScore: null,
    };
  }

  let totalMass = 0;
  for (const score of strongestByActor.values()) {
    totalMass += score;
  }

  const risingScore = Math.max(0, Math.min(1, totalMass / (totalMass + saturationVelocity)));
  return {
    postId: input.postId,
    uniqueActorCount,
    risingQualified: true,
    risingScore,
  };
}
