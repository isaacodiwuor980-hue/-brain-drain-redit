/**
 * Zero-AI stylometric communication vector.
 *
 * `computeCommunicationVector` distils a text into the 4 scientifically
 * motivated dimensions the matcher compares — pure string math, no models,
 * no network, deterministic across runs:
 *
 *   1. avg_sentence_length_norm — analytical depth vs. punchy style
 *      (words per sentence, normalized against a 30-word ceiling).
 *   2. question_ratio            — inquisitive vs. declarative stance
 *      (questions as a share of sentences).
 *   3. expressiveness_score      — punctuation-driven warmth/energy
 *      (exclamations + ellipses per sentence, normalized against 2).
 *   4. lexical_diversity         — vocabulary spread (unique/total words).
 *
 * Short texts carry no stable signal, so fewer than MIN_WORDS returns null
 * and callers skip the update instead of polluting the EMA. `emaUpdate`
 * applies the spec'd exponential moving average (alpha = 0.2): a new sample
 * moves the stored vector 20 % toward itself, which keeps the profile stable
 * while still tracking genuine style drift.
 *
 * All components are clamped to [0, 1]; consumers treat a missing vector as
 * neutral (0.5), never as zero.
 */

/** Samples shorter than this many words are too noisy to update the EMA. */
export const MIN_WORDS = 5;
/** EMA smoothing factor from the spec. */
export const EMA_ALPHA = 0.2;
/** Sentence length (words) that maps to the maximum analytical-depth score. */
const SENTENCE_LENGTH_CEILING = 30;
/** Exclamation/ellipsis marks per sentence that map to full expressiveness. */
const EXPRESSIVENESS_CEILING = 2;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

function tokenizeWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function splitSentences(text: string): string[] {
  const parts = text.split(/[.!?…]+/).map((part) => part.trim()).filter(Boolean);
  // A single un-punctuated line still counts as one sentence.
  return parts.length > 0 ? parts : [text.trim()].filter(Boolean);
}

/**
 * Computes the 4-float communication vector for a text, or null when the
 * text is empty/too short to yield a stable signal.
 *
 * Example: "Do you need help with calculus? I teach math every Saturday!!"
 * → long-ish interrogative sentence with strong punctuation →
 * mid analytical depth, high question ratio, high expressiveness.
 */
export function computeCommunicationVector(text: string): number[] | null {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;

  const words = tokenizeWords(cleaned);
  if (words.length < MIN_WORDS) return null;

  const sentences = splitSentences(cleaned);
  const sentenceCount = Math.max(1, sentences.length);

  // 1. Analytical depth: average sentence length against a 30-word ceiling.
  const avgSentenceLength = words.length / sentenceCount;
  const analyticalDepth = clamp01(avgSentenceLength / SENTENCE_LENGTH_CEILING);

  // 2. Inquisitive stance: share of sentences ending in a question mark.
  const questionCount = (cleaned.match(/\?/g) ?? []).length;
  const questionRatio = clamp01(questionCount / sentenceCount);

  // 3. Expressiveness: exclamations and ellipses per sentence, 2 = full.
  const expressiveMarks =
    (cleaned.match(/!/g) ?? []).length + (cleaned.match(/…|\.\.\./g) ?? []).length;
  const expressiveness = clamp01(expressiveMarks / sentenceCount / EXPRESSIVENESS_CEILING);

  // 4. Vocabulary spread: unique words over total words.
  const lexicalDiversity = clamp01(new Set(words).size / words.length);

  return [analyticalDepth, questionRatio, expressiveness, lexicalDiversity];
}

/**
 * Exponential moving average of a stored vector toward a new sample.
 * `previous = null` (first text ever) adopts the sample outright.
 * Alpha defaults to the spec's 0.2. Result is clamped to [0, 1].
 */
export function emaUpdate(
  previous: number[] | null,
  incoming: number[],
  alpha: number = EMA_ALPHA,
): number[] {
  if (!previous || previous.length !== incoming.length) return incoming.map(clamp01);
  return previous.map((value, index) =>
    clamp01((1 - alpha) * value + alpha * incoming[index]),
  );
}

/**
 * Inverse-Euclidean similarity between two 4-float vectors in [0,1]^4.
 * Maximum distance is 2 (opposite corners), so the result lands in [0,1].
 * Returns the neutral 0.5 when either side has no vector yet.
 */
export function communicationSimilarity(a: number[] | null, b: number[] | null): number {
  if (!a || !b || a.length !== 4 || b.length !== 4) return 0.5;
  const squaredDistance = a.reduce(
    (sum, value, index) => sum + (value - b[index]) ** 2,
    0,
  );
  return clamp01(1 - Math.sqrt(squaredDistance) / 2);
}
