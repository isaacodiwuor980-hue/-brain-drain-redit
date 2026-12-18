import { describe, expect, it } from "vitest";
import {
  EMA_ALPHA,
  communicationSimilarity,
  computeCommunicationVector,
  emaUpdate,
} from "./communication";

/**
 * Pins the zero-AI stylometry contract: 4-float vectors in [0,1], short
 * texts rejected, EMA α = 0.2 adoption/blend behavior, and neutral-0.5
 * similarity when either side has no vector.
 */

describe("computeCommunicationVector", () => {
  it("returns null for empty or too-short text", () => {
    expect(computeCommunicationVector("")).toBeNull();
    expect(computeCommunicationVector("   \n\t ")).toBeNull();
    // Fewer than MIN_WORDS words — "hi there" is 2 words.
    expect(computeCommunicationVector("hi there")).toBeNull();
    expect(computeCommunicationVector("one two three four")).toBeNull(); // 4 words
    expect(computeCommunicationVector("one two three four five")).not.toBeNull(); // exactly MIN_WORDS
  });

  it("returns exactly 4 finite components clamped to [0,1]", () => {
    const text =
      "Do you need help with calculus? I teach math every Saturday!! " +
      "Bring your questions and we will solve them together... " +
      "Practice makes progress and consistent effort builds real mastery over time.";
    const vector = computeCommunicationVector(text);
    expect(vector).not.toBeNull();
    expect(vector!).toHaveLength(4);
    for (const component of vector!) {
      expect(Number.isFinite(component)).toBe(true);
      expect(component).toBeGreaterThanOrEqual(0);
      expect(component).toBeLessThanOrEqual(1);
    }
  });

  it("scores question-heavy text higher on question_ratio", () => {
    const questions = computeCommunicationVector(
      "Are you coming today? Did you bring the notes? " +
        "Shall we start the review? Can you share the syllabus? " +
        "Will you join the study group?",
    );
    const statements = computeCommunicationVector(
      "We are meeting today in the main hall with the whole group. " +
        "The notes were distributed earlier this morning by the team. " +
        "The review will begin shortly after everyone settles down now.",
    );
    expect(questions).not.toBeNull();
    expect(statements).not.toBeNull();
    expect(questions![1]).toBeGreaterThan(statements![1]);
  });

  it("scores exclamation-heavy text higher on expressiveness", () => {
    const excited = computeCommunicationVector(
      "This is wonderful!! Great job everyone!! Fantastic work today!! " +
        "We did it again!! Amazing results all around!!",
    );
    const flat = computeCommunicationVector(
      "The meeting is scheduled for tomorrow morning in the usual room. " +
        "Please bring the quarterly figures and the draft proposal documents. " +
        "We will review everything step by step together.",
    );
    expect(excited![2]).toBeGreaterThan(flat![2]);
  });

  it("repetitive text scores lower on lexical_diversity", () => {
    const repetitive = computeCommunicationVector(
      "again and again and again and again and again and again and again",
    );
    const varied = computeCommunicationVector(
      "bright falcons glide above quiet meadows while gentle winds carry seeds",
    );
    expect(repetitive![3]).toBeLessThan(varied![3]);
  });

  it("is deterministic for the same input", () => {
    const text = "Deterministic stylometry must produce identical output twice.";
    expect(computeCommunicationVector(text)).toEqual(computeCommunicationVector(text));
  });
});

describe("emaUpdate", () => {
  const sample = [1, 0, 0.5, 0.25];
  const previous = [0, 1, 0, 1];

  it("adopts the first sample outright when previous is null", () => {
    expect(emaUpdate(null, sample)).toEqual(sample);
  });

  it("blends with alpha 0.2: 80% previous + 20% incoming", () => {
    expect(EMA_ALPHA).toBe(0.2);
    const result = emaUpdate(previous, sample);
    // index 0: 0.8·0 + 0.2·1 = 0.2; index 1: 0.8·1 + 0.2·0 = 0.8;
    // index 2: 0.8·0 + 0.2·0.5 = 0.1; index 3: 0.8·1 + 0.2·0.25 = 0.85.
    expect(result[0]).toBeCloseTo(0.2, 10);
    expect(result[1]).toBeCloseTo(0.8, 10);
    expect(result[2]).toBeCloseTo(0.1, 10);
    expect(result[3]).toBeCloseTo(0.85, 10);
  });

  it("keeps both sides inside [0,1]", () => {
    const result = emaUpdate([1, 1, 1, 1], [1, 1, 1, 1]);
    expect(result.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it("adopts the sample when length mismatches (defensive)", () => {
    expect(emaUpdate([0.5, 0.5], sample)).toEqual(sample);
  });

  it("does not mutate its inputs", () => {
    const prevCopy = [...previous];
    const incomingCopy = [...sample];
    emaUpdate(previous, sample);
    expect(previous).toEqual(prevCopy);
    expect(sample).toEqual(incomingCopy);
  });
});

describe("communicationSimilarity", () => {
  it("returns 1 for identical vectors and 0 for opposite corners", () => {
    expect(communicationSimilarity([0.2, 0.4, 0.6, 0.8], [0.2, 0.4, 0.6, 0.8])).toBeCloseTo(1, 10);
    // Distance between (0,0,0,0) and (1,1,1,1) is 2 → 1 − 2/2 = 0.
    expect(communicationSimilarity([0, 0, 0, 0], [1, 1, 1, 1])).toBeCloseTo(0, 10);
  });

  it("returns neutral 0.5 when either side is missing or malformed", () => {
    expect(communicationSimilarity(null, [0, 0, 0, 0])).toBe(0.5);
    expect(communicationSimilarity([0, 0, 0, 0], null)).toBe(0.5);
    expect(communicationSimilarity([0.5], [0.5])).toBe(0.5); // wrong length
    expect(communicationSimilarity(null, null)).toBe(0.5);
  });

  it("is symmetric", () => {
    const a = [0.1, 0.9, 0.3, 0.7];
    const b = [0.4, 0.4, 0.4, 0.4];
    expect(communicationSimilarity(a, b)).toBeCloseTo(communicationSimilarity(b, a), 10);
  });
});
