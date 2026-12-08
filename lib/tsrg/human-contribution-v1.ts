/**
 * Human-contribution matching for offline TSRG evaluation only.
 *
 * Uses structured post intent and normalized, privacy-approved signals.
 * It does not infer hunger, happiness, anger, fatigue, consciousness, health,
 * or any other sensitive/physiological state. Routine fit must come from a
 * user-selected routine preference, never passive device surveillance.
 *
 * This module is not wired to feed collection, persistence, API routes, or
 * live ranking. Its experimental weights are not approved production policy.
 */

export const CONTRIBUTION_INTENTS = [
  "accuracy",
  "problem_solving",
  "debate",
  "idea_generation",
  "experience_exchange",
] as const;

export type ContributionIntent = typeof CONTRIBUTION_INTENTS[number];

export interface HumanContributionProfile {
  readonly personalizationEnabled: boolean;
  /** Explicit or privacy-approved topic interest, separate from capability. */
  readonly topicInterest?: Readonly<Record<string, number>>;
  /** Normalized capability evidence; not a public expertise badge or truth score. */
  readonly topicCapability?: Readonly<Record<string, number>>;
  readonly intentAffinity?: Partial<Record<ContributionIntent, number>>;
  readonly challengePreference?: number;
}

export interface HumanContributionCandidate {
  readonly id: string;
  readonly topicId: string;
  /** Structured author-selected/classified intent; no comment/post text is read here. */
  readonly intent: ContributionIntent;
  readonly difficulty: number;
  readonly signals: Readonly<{
    /** Independently evaluated content usefulness, not raw popularity. */
    quality: number;
    freshness: number;
    /** Open need, e.g. an unanswered question; normalized by a trusted caller. */
    unresolvedNeed: number;
    novelty: number;
    /** Explicit follow/circle relationship relevance, not inferred intimacy. */
    socialRelevance: number;
  }>;
}

export interface HumanContributionContext {
  /** A goal the user explicitly chooses for this session. */
  readonly sessionGoal?: ContributionIntent | null;
  /** Match to a routine window the user explicitly configured. */
  readonly userSelectedRoutineFit?: number;
}

export interface HumanContributionComponents {
  readonly quality: number;
  readonly topicInterest: number;
  readonly topicCapability: number;
  readonly intentFit: number;
  readonly challengeFit: number;
  readonly unresolvedNeed: number;
  readonly freshness: number;
  readonly novelty: number;
  readonly routineFit: number;
  readonly socialRelevance: number;
}

export interface HumanContributionScore {
  readonly candidateId: string;
  readonly score: number;
  readonly components: HumanContributionComponents;
}

/**
 * Initial comparison weights only. They sum to one, but are not calibrated,
 * user-tested, fairness-reviewed, or approved for live feed ordering.
 */
export const HUMAN_CONTRIBUTION_EXPERIMENTAL_WEIGHTS = Object.freeze({
  quality: 0.15,
  topicInterest: 0.15,
  topicCapability: 0.15,
  intentFit: 0.15,
  challengeFit: 0.15,
  unresolvedNeed: 0.1,
  freshness: 0.05,
  novelty: 0.05,
  routineFit: 0.025,
  socialRelevance: 0.025,
});

const INTENT_SET = new Set<string>(CONTRIBUTION_INTENTS);

function assertUnit(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be between zero and one`);
  }
}

function assertIntent(value: unknown, name: string): asserts value is ContributionIntent {
  if (typeof value !== "string" || !INTENT_SET.has(value)) {
    throw new RangeError(`Invalid ${name}`);
  }
}

function readProfileValue(
  values: Readonly<Record<string, number>> | undefined,
  key: string,
  label: string,
): number {
  if (values !== undefined && (!values || typeof values !== "object" || Array.isArray(values))) {
    throw new RangeError(`${label} map must be an object`);
  }
  if (!values || !Object.prototype.hasOwnProperty.call(values, key)) return 0.5;
  const value = values[key];
  assertUnit(value, label);
  return value;
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function validateCandidate(candidate: HumanContributionCandidate): void {
  if (
    !candidate ||
    typeof candidate.id !== "string" ||
    !candidate.id.trim() ||
    candidate.id.length > 120 ||
    typeof candidate.topicId !== "string" ||
    !candidate.topicId.trim() ||
    candidate.topicId.length > 120
  ) throw new RangeError("Invalid human-contribution candidate");
  assertIntent(candidate.intent, "candidate intent");
  assertUnit(candidate.difficulty, "difficulty");
  if (!candidate.signals) throw new RangeError("Candidate signals are required");
  assertUnit(candidate.signals.quality, "quality");
  assertUnit(candidate.signals.freshness, "freshness");
  assertUnit(candidate.signals.unresolvedNeed, "unresolvedNeed");
  assertUnit(candidate.signals.novelty, "novelty");
  assertUnit(candidate.signals.socialRelevance, "socialRelevance");
}

function challengeFit(capability: number, preference: number, difficulty: number): number {
  // Aim slightly above demonstrated capability; preference controls the stretch.
  const targetDifficulty = clampUnit(capability + 0.05 + preference * 0.25);
  return clampUnit(1 - Math.abs(difficulty - targetDifficulty) / 0.65);
}

export function scoreHumanContributionCandidate(
  candidate: HumanContributionCandidate,
  profile: HumanContributionProfile,
  context: HumanContributionContext = {},
): HumanContributionScore {
  validateCandidate(candidate);
  if (!profile || typeof profile !== "object" || Array.isArray(profile) ||
      typeof profile.personalizationEnabled !== "boolean") {
    throw new RangeError("Invalid human-contribution profile");
  }
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    throw new RangeError("Invalid human-contribution context");
  }
  if (context.sessionGoal !== undefined && context.sessionGoal !== null) {
    assertIntent(context.sessionGoal, "session goal");
  }
  // Do not even read routine preference data while personalization is off.
  const personalized = profile.personalizationEnabled;
  if (personalized && context.userSelectedRoutineFit !== undefined) {
    assertUnit(context.userSelectedRoutineFit, "userSelectedRoutineFit");
  }

  // When long-term personalization is off, do not read the stored profile maps.
  const topicInterest = personalized
    ? readProfileValue(profile.topicInterest, candidate.topicId, "topic interest")
    : 0.5;
  const topicCapability = personalized
    ? readProfileValue(profile.topicCapability, candidate.topicId, "topic capability")
    : 0.5;
  if (personalized && profile.intentAffinity !== undefined &&
      (!profile.intentAffinity || typeof profile.intentAffinity !== "object" || Array.isArray(profile.intentAffinity))) {
    throw new RangeError("intentAffinity must be an object");
  }
  const intentAffinity = personalized && profile.intentAffinity &&
      Object.prototype.hasOwnProperty.call(profile.intentAffinity, candidate.intent)
    ? profile.intentAffinity[candidate.intent] as number
    : 0.5;

  if (personalized) {
    assertUnit(intentAffinity, "intent affinity");
  }

  const preference = personalized ? (profile.challengePreference ?? 0.5) : 0.5;
  assertUnit(preference, "challengePreference");

  // A directly selected session goal may be honored even when long-term
  // personalization is off. No mood or emotion inference is involved.
  const intentFit = context.sessionGoal
    ? (context.sessionGoal === candidate.intent ? 1 : 0.25)
    : intentAffinity;

  // A routine signal is used only when long-term personalization is enabled
  // and the value originates from an explicit user-selected routine window.
  const routineFit = personalized
    ? (context.userSelectedRoutineFit ?? 0.5)
    : 0.5;

  const components: HumanContributionComponents = Object.freeze({
    quality: candidate.signals.quality,
    topicInterest,
    topicCapability,
    intentFit,
    challengeFit: personalized ? challengeFit(topicCapability, preference, candidate.difficulty) : 0.5,
    unresolvedNeed: candidate.signals.unresolvedNeed,
    freshness: candidate.signals.freshness,
    novelty: candidate.signals.novelty,
    routineFit,
    socialRelevance: candidate.signals.socialRelevance,
  });

  const weights = HUMAN_CONTRIBUTION_EXPERIMENTAL_WEIGHTS;
  const score =
    weights.quality * components.quality +
    weights.topicInterest * components.topicInterest +
    weights.topicCapability * components.topicCapability +
    weights.intentFit * components.intentFit +
    weights.challengeFit * components.challengeFit +
    weights.unresolvedNeed * components.unresolvedNeed +
    weights.freshness * components.freshness +
    weights.novelty * components.novelty +
    weights.routineFit * components.routineFit +
    weights.socialRelevance * components.socialRelevance;

  if (!Number.isFinite(score)) throw new RangeError("Invalid human-contribution score");
  return Object.freeze({
    candidateId: candidate.id,
    score: clampUnit(score),
    components,
  });
}

/** Scores a candidate set without imposing tie-breaking or changing feed order. */
export function scoreHumanContributionCandidates(
  candidates: readonly HumanContributionCandidate[],
  profile: HumanContributionProfile,
  context: HumanContributionContext = {},
): HumanContributionScore[] {
  if (!Array.isArray(candidates)) throw new RangeError("Candidates must be an array");
  const ids = new Set<string>();
  for (const candidate of candidates) {
    validateCandidate(candidate);
    if (ids.has(candidate.id)) throw new RangeError("Duplicate candidate id");
    ids.add(candidate.id);
  }
  return candidates.map(candidate => scoreHumanContributionCandidate(candidate, profile, context));
}
