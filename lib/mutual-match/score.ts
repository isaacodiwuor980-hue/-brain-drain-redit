/**
 * Deterministic mutual-match scoring — pure math, zero AI.
 *
 * Implements the master ranking formula from the architectural spec:
 *
 *   MatchScore = 0.45 · MutualUtility
 *              + 0.25 · ProximityScore
 *              + 0.15 · OCEAN_And_Style
 *              + 0.10 · ChronotypeOverlap
 *              + 0.05 · TrustScore
 *
 * Every component is computed in [0, 1]; missing signals are neutral (0.5),
 * never zero, so an incomplete profile is not punished — it just carries no
 * evidence either way. The one deliberate exception: proximity with no
 * geolocation opt-in contributes 0, because awarding "nearby" credit to an
 * unknown location would be a lie the user can see.
 *
 * MutualUtility is bidirectional supply/demand overlap:
 *   A_helps_B = |A.offers ∩ B.needs| / max(1, |B.needs|)
 *   B_helps_A = |B.offers ∩ A.needs| / max(1, |A.needs|)
 *   covered   = (A_helps_B + B_helps_A) / 2
 *   utility   = 0.5 + covered / 2 when BOTH directions are non-zero, else
 *               covered — true two-way matches (Farmer ↔ Businessman, Student ↔
 *               Teacher) always outrank one-way favors.
 *
 * OCEAN comes from the existing BFI-10 rows (1–5 Likert), normalized to
 * [0,1]; emotional_stability is the inversion of neuroticism. Conscientiousness
 * and agreeableness demand high similarity (reliable, respectful partners);
 * extraversion allows complementary balance (quiet builder ↔ outgoing seller).
 * The style half blends in inverse-Euclidean communication-vector similarity.
 *
 * Chronotype is cosine similarity over the two 24-bucket hourly histograms,
 * bucketed by UTC hour so it measures when two people are actually around.
 *
 * Proximity scores H3 res-8 cells: same cell = 1.0, adjacent ring decays
 * with grid distance; no cells on either side = 0 (see header).
 */

import { communicationSimilarity } from "./communication";
import { dnaSimilarity, MATCH_LANGUAGES, sharedLanguages, type DnaAnswers, type MatchLanguage } from "./preferences";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** BFI-10 trait scores, already normalized to [0,1]. */
export interface OceanTraits {
  openness: number;
  conscientiousness: number;
  extraversion: number;
  agreeableness: number;
  /** 1 − normalized neuroticism. */
  emotionalStability: number;
}

export interface MatchInputs {
  /** Optional, self-declared (see preferences.ts). */
  myLanguages?: string[];
  theirLanguages?: string[];
  myDna?: DnaAnswers | null;
  theirDna?: DnaAnswers | null;
  /** Caller's normalized offer tags. */
  myOffers: string[];
  /** Caller's normalized need tags. */
  myNeeds: string[];
  theirOffers: string[];
  theirNeeds: string[];
  /** Caller's BFI-10 traits, or null when the test was skipped. */
  myOcean: OceanTraits | null;
  theirOcean: OceanTraits | null;
  /** 4-float stylometric vectors, or null when no text signal exists. */
  myCommVector: number[] | null;
  theirCommVector: number[] | null;
  /** 24 hourly buckets (UTC hour). */
  myHourlyActivity: number[] | null;
  theirHourlyActivity: number[] | null;
  /** H3 res-8 cells, or null when geolocation was never granted. */
  myH3Res8: string | null;
  theirH3Res8: string | null;
  /** Grid distance in cells between the two res-8 cells, null if unknown. */
  h3GridDistance: number | null;
  /** Both users share a res-6 (city-district sized) cell. */
  sameRegion?: boolean;
  /** [0,1] trust accumulator; defaults applied by the caller. */
  myTrust: number;
  theirTrust: number;
}

export interface MatchBreakdown {
  mutualUtility: number;
  proximity: number;
  oceanAndStyle: number;
  chronotype: number;
  trust: number;
}

export interface MatchScoreResult {
  sharedLanguages?: string[];
  score: number;
  breakdown: MatchBreakdown;
  /** True when both utility directions are non-zero (2× bonus applied). */
  isMutual: boolean;
  /** Tags that made the match, for the "why they match" explanation. */
  matchedTags: string[];
}

/** Spec weights — exported so tests pin them against the formula. */
export const MATCH_WEIGHTS = {
  mutualUtility: 0.45,
  proximity: 0.25,
  oceanAndStyle: 0.15,
  chronotype: 0.1,
  trust: 0.05,
} as const;

const NEUTRAL = 0.5;
const SAME_REGION_PROXIMITY = 0.25;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

// ---------------------------------------------------------------------------
// Component 1 — bidirectional mutual utility (weight 0.45)
// ---------------------------------------------------------------------------

export interface MutualUtilityResult {
  score: number;
  aHelpsB: number;
  bHelpsA: number;
  isMutual: boolean;
  /** Overlap tags in both directions, for explanations. */
  matchedTags: string[];
}

/**
 * A business that needs customers is helped by anyone who needs what it sells:
 * that person IS the customer. So "customer" counts as offered by the other
 * side when, and only when, they need something this side offers.
 */
export function withCustomers(
  myOffers: readonly string[],
  myNeeds: readonly string[],
  theirOffers: readonly string[],
  theirNeeds: readonly string[],
): { myOffers: string[]; theirOffers: string[] } {
  const buys = (needs: readonly string[], offers: readonly string[]) =>
    needs.some((tag) => tag !== CUSTOMER && offers.includes(tag));
  const add = (offers: readonly string[], wanted: readonly string[], isBuyer: boolean) =>
    isBuyer && wanted.includes(CUSTOMER) && !offers.includes(CUSTOMER) ? [...offers, CUSTOMER] : [...offers];
  return {
    myOffers: add(myOffers, theirNeeds, buys(myNeeds, theirOffers)),
    theirOffers: add(theirOffers, myNeeds, buys(theirNeeds, myOffers)),
  };
}

const CUSTOMER = "customer";

export function mutualUtility(
  aOffers: readonly string[],
  aNeeds: readonly string[],
  bOffers: readonly string[],
  bNeeds: readonly string[],
): MutualUtilityResult {
  const aOfferSet = new Set(aOffers);
  const bOfferSet = new Set(bOffers);
  const aNeedSet = new Set(aNeeds);
  const bNeedSet = new Set(bNeeds);

  const aHelpsB = bNeedSet.size === 0
    ? 0
    : [...bNeedSet].filter((tag) => aOfferSet.has(tag)).length / bNeedSet.size;
  const bHelpsA = aNeedSet.size === 0
    ? 0
    : [...aNeedSet].filter((tag) => bOfferSet.has(tag)).length / aNeedSet.size;

  const isMutual = aHelpsB > 0 && bHelpsA > 0;
  // One-way reaches at most 0.5. Two-way starts above 0.5 and keeps rising with
  // how much of each side's needs is met, so two-way matches do not all tie.
  const covered = (aHelpsB + bHelpsA) / 2;
  const score = isMutual ? 0.5 + covered / 2 : covered;

  const matchedTags = [
    ...[...bNeedSet].filter((tag) => aOfferSet.has(tag)),
    ...[...aNeedSet].filter((tag) => bOfferSet.has(tag)),
  ].filter((tag, index, all) => all.indexOf(tag) === index);

  return { score: clamp01(score), aHelpsB, bHelpsA, isMutual, matchedTags };
}

// ---------------------------------------------------------------------------
// Component 2 — OCEAN + communication style (weight 0.15)
// ---------------------------------------------------------------------------

/**
 * Normalizes raw BFI-10 1–5 trait scores to [0,1]. Emotional stability is
 * the inverted neuroticism. Returns null when any score is out of range so
 * a corrupt row degrades to neutral instead of skewing the ranking.
 */
export function normalizeBfi10(scores: {
  openness: number;
  conscientiousness: number;
  extraversion: number;
  agreeableness: number;
  neuroticism: number;
}): OceanTraits | null {
  const all = [
    scores.openness,
    scores.conscientiousness,
    scores.extraversion,
    scores.agreeableness,
    scores.neuroticism,
  ];
  if (all.some((value) => !Number.isFinite(value) || value < 1 || value > 5)) return null;
  const toUnit = (value: number) => (value - 1) / 4;
  return {
    openness: toUnit(scores.openness),
    conscientiousness: toUnit(scores.conscientiousness),
    extraversion: toUnit(scores.extraversion),
    agreeableness: toUnit(scores.agreeableness),
    emotionalStability: 1 - toUnit(scores.neuroticism),
  };
}

const similarity = (a: number, b: number) => 1 - Math.abs(a - b);

/**
 * OCEAN compatibility in [0,1].
 *
 * Conscientiousness + agreeableness are similarity-weighted heavily (a
 * partner who is equally reliable and respectful). Extraversion uses
 * complementarity-allowed scoring: similarity and balance (A high + B low)
 * both count, so a quiet builder can pair with an outgoing salesperson.
 * Openness and emotional stability are plain similarity.
 */
export function oceanCompatibility(a: OceanTraits, b: OceanTraits): number {
  const c = similarity(a.conscientiousness, b.conscientiousness);
  const ag = similarity(a.agreeableness, b.agreeableness);
  const o = similarity(a.openness, b.openness);
  const s = similarity(a.emotionalStability, b.emotionalStability);
  // Extraversion: max(similarity, complementarity). Complementarity measures
  // how close the pair's sum is to 1 (one high, one low).
  const eSim = similarity(a.extraversion, b.extraversion);
  const eComp = 1 - Math.abs(a.extraversion + b.extraversion - 1);
  const e = Math.max(eSim, eComp);

  // Weights: C 0.30, A 0.30, E 0.15, O 0.125, S 0.125 → sum 1.
  return clamp01(0.3 * c + 0.3 * ag + 0.15 * e + 0.125 * o + 0.125 * s);
}

/**
 * Combined OCEAN-and-style component in [0,1]: the average of personality
 * compatibility and communication-vector similarity. Either half missing
 * falls back to neutral 0.5 for that half only.
 */
export function oceanAndStyle(
  myOcean: OceanTraits | null,
  theirOcean: OceanTraits | null,
  myComm: number[] | null,
  theirComm: number[] | null,
): number {
  const personality =
    myOcean && theirOcean ? oceanCompatibility(myOcean, theirOcean) : NEUTRAL;
  const style = communicationSimilarity(myComm, theirComm);
  return clamp01((personality + style) / 2);
}

// ---------------------------------------------------------------------------
// Component 3 — chronotype overlap (weight 0.10)
// ---------------------------------------------------------------------------

/**
 * Cosine similarity of two 24-bucket hourly histograms in [0,1].
 * Both empty (all zeros) or missing → neutral 0.5 (no signal), never 0:
 * a user who has simply not interacted yet has not proven they are a
 * night owl.
 */
export function chronotypeOverlap(a: number[] | null, b: number[] | null): number {
  if (!a || !b || a.length !== 24 || b.length !== 24) return NEUTRAL;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < 24; i += 1) {
    const x = Math.max(0, a[i]);
    const y = Math.max(0, b[i]);
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return NEUTRAL;
  return clamp01(dot / (Math.sqrt(normA) * Math.sqrt(normB)));
}

// ---------------------------------------------------------------------------
// Component 4 — hyper-local proximity (weight 0.25)
// ---------------------------------------------------------------------------

/**
 * H3 res-8 proximity in [0,1]:
 *   same cell        → 1.0
 *   grid distance d  → 1 / (1 + d)  (adjacent ring ≈ 0.5, decays smoothly)
 *   either side null → 0.0 — unknown location earns no "nearby" credit.
 */
export function proximityScore(gridDistance: number | null): number {
  if (gridDistance === null || !Number.isFinite(gridDistance) || gridDistance < 0) {
    return 0;
  }
  return clamp01(1 / (1 + gridDistance));
}

// ---------------------------------------------------------------------------
// Component 5 — trust (weight 0.05)
// ---------------------------------------------------------------------------

/** Clamps a stored trust accumulator into [0,1]; null/invalid → neutral. */
export function trustComponent(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return NEUTRAL;
  return clamp01(value);
}

// ---------------------------------------------------------------------------
// Master formula
// ---------------------------------------------------------------------------

/** A language gap lowers a match but never hides it. */
const NO_SHARED_LANGUAGE_FACTOR = 0.85;

/**
 * Computes the spec's weighted MatchScore plus the breakdown and the
 * matched-tag evidence used by the "why they match" copy.
 *
 * Deterministic: same inputs → same score, no randomness, no I/O.
 */
export function computeMatchScore(inputs: MatchInputs): MatchScoreResult {
  const offers = withCustomers(inputs.myOffers, inputs.myNeeds, inputs.theirOffers, inputs.theirNeeds);
  const utility = mutualUtility(offers.myOffers, inputs.myNeeds, offers.theirOffers, inputs.theirNeeds);

  // Sharing the wider res-6 cell is worth a floor: a few kilometres apart is
  // still the same part of town, which res-8 decay alone scores near zero.
  const located = Boolean(inputs.myH3Res8 && inputs.theirH3Res8);
  const proximity = !located
    ? 0
    : Math.max(
        proximityScore(inputs.h3GridDistance),
        inputs.sameRegion ? SAME_REGION_PROXIMITY : 0,
      );

  const personalityAndStyle = oceanAndStyle(
    inputs.myOcean,
    inputs.theirOcean,
    inputs.myCommVector,
    inputs.theirCommVector,
  );

  // Friendship DNA, when both answered enough, counts as half of this part.
  const dna = dnaSimilarity(inputs.myDna, inputs.theirDna);
  const temperament = dna === null ? personalityAndStyle : (personalityAndStyle + dna) / 2;

  // Only when both people named their languages is there anything to compare.
  const mine = inputs.myLanguages ?? [];
  const theirs = inputs.theirLanguages ?? [];
  const common = sharedLanguages(mine, theirs);
  const languageGap = mine.length > 0 && theirs.length > 0 && common.length === 0;

  const chronotype = chronotypeOverlap(
    inputs.myHourlyActivity,
    inputs.theirHourlyActivity,
  );

  const trust = (trustComponent(inputs.myTrust) + trustComponent(inputs.theirTrust)) / 2;

  const breakdown: MatchBreakdown = {
    mutualUtility: utility.score,
    proximity,
    oceanAndStyle: temperament,
    chronotype,
    trust,
  };

  const score = clamp01(
    MATCH_WEIGHTS.mutualUtility * breakdown.mutualUtility +
      MATCH_WEIGHTS.proximity * breakdown.proximity +
      MATCH_WEIGHTS.oceanAndStyle * breakdown.oceanAndStyle +
      MATCH_WEIGHTS.chronotype * breakdown.chronotype +
      MATCH_WEIGHTS.trust * breakdown.trust,
  );

  return {
    score: languageGap ? score * NO_SHARED_LANGUAGE_FACTOR : score,
    sharedLanguages: common,
    breakdown,
    isMutual: utility.isMutual,
    matchedTags: utility.matchedTags,
  };
}

/**
 * Builds the human-readable "why they match" lines from a result — the
 * honest version: only components with real evidence get a line, and the
 * numbers shown are the actual breakdown values.
 */
export function explainMatch(
  result: MatchScoreResult,
  theirDisplayName: string,
): string[] {
  const reasons: string[] = [];
  const { breakdown, matchedTags, isMutual } = result;

  if (matchedTags.length > 0) {
    const tags = matchedTags.slice(0, 3).join(", ");
    reasons.push(
      isMutual
        ? `Two-way fit: ${tags} flows both directions with ${theirDisplayName}`
        : `Tag overlap: ${tags}`,
    );
  }
  const spoken = result.sharedLanguages ?? [];
  if (spoken.length > 0) {
    reasons.push(`You both speak ${spoken.map((code) => MATCH_LANGUAGES[code as MatchLanguage] ?? code).join(", ")}`);
  }
  if (breakdown.proximity >= 0.2) {
    reasons.push(breakdown.proximity >= 0.5 ? "Very close to you" : "In your area");
  }
  if (breakdown.oceanAndStyle > 0.7) {
    reasons.push(`Compatible personality & communication style (${Math.round(breakdown.oceanAndStyle * 100)}%)`);
  }
  if (breakdown.chronotype > 0.7) {
    reasons.push(`Similar daily rhythm (${Math.round(breakdown.chronotype * 100)}%)`);
  }
  if (reasons.length === 0) {
    reasons.push(`Ranked ${Math.round(result.score * 100)}% by profile signals`);
  }
  return reasons;
}
