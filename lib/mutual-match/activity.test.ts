import { describe, expect, it } from "vitest";
import { HOURS_PER_DAY, incrementHour, normalizeHistogram } from "./activity";

/**
 * Pins the chronotype histogram contract: 24 buckets, non-mutating
 * increments with a 10k cap, invalid input never throws, and unusable
 * stored values normalize to null (neutral) rather than all-zeros
 * (which would read as "active at no hour").
 */

const zeros = () => new Array(HOURS_PER_DAY).fill(0);

describe("HOURS_PER_DAY", () => {
  it("is 24", () => {
    expect(HOURS_PER_DAY).toBe(24);
  });
});

describe("incrementHour", () => {
  it("increments exactly one bucket on a copy", () => {
    const current = zeros();
    const next = incrementHour(current, 9);
    expect(next[9]).toBe(1);
    expect(next.filter((v) => v > 0)).toHaveLength(1);
    expect(current[9]).toBe(0); // input untouched
  });

  it("handles every valid hour 0..23", () => {
    let hist = zeros();
    for (let hour = 0; hour < HOURS_PER_DAY; hour += 1) {
      hist = incrementHour(hist, hour);
      expect(hist[hour]).toBe(1);
    }
    expect(hist.reduce((sum, v) => sum + v, 0)).toBe(HOURS_PER_DAY);
  });

  it("caps buckets at 10000", () => {
    const full = zeros();
    full[5] = 10_000;
    expect(incrementHour(full, 5)[5]).toBe(10_000);
    const over = zeros();
    over[5] = 99_999;
    expect(incrementHour(over, 5)[5]).toBe(10_000);
  });

  it("returns a fresh zeroed histogram for invalid hours (no increment)", () => {
    const current = zeros();
    current[3] = 7;
    const negative = incrementHour(current, -1);
    const tooLarge = incrementHour(current, 24);
    const fractional = incrementHour(current, 2.5);
    for (const result of [negative, tooLarge, fractional]) {
      expect(result).toEqual(current); // valid buckets preserved, none bumped
    }
    // Invalid hour never writes into a valid bucket.
    expect(negative[0]).toBe(0);
    expect(negative[23]).toBe(0);
  });

  it("rebuilt a malformed current value into a usable histogram", () => {
    const result = incrementHour("garbage" as unknown as number[], 4);
    expect(result).toHaveLength(HOURS_PER_DAY);
    expect(result[4]).toBe(1);
    expect(result.reduce((sum, v) => sum + v, 0)).toBe(1);
  });

  it("sanitizes non-numeric buckets to zero while counting the new hour", () => {
    const malformed = zeros();
    malformed[2] = Number.NaN;
    malformed[6] = -5;
    const result = incrementHour(malformed, 6);
    expect(result[2]).toBe(0);
    expect(result[6]).toBe(1); // negative bucket reset then incremented
  });
});

describe("normalizeHistogram", () => {
  it("accepts a healthy histogram including string-encoded numbers", () => {
    const stored = zeros();
    stored[8] = 3;
    expect(normalizeHistogram(stored)).toEqual(stored);
    const stringified = zeros();
    stringified[8] = "3" as unknown as number;
    const normalized = normalizeHistogram(stringified);
    expect(normalized![8]).toBe(3);
    expect(normalized!.reduce((sum, v) => sum + v, 0)).toBe(3);
  });

  it("returns null for unusable values (never all-zeros)", () => {
    expect(normalizeHistogram(null)).toBeNull();
    expect(normalizeHistogram(undefined)).toBeNull();
    expect(normalizeHistogram("24,3,1")).toBeNull();
    expect(normalizeHistogram([1, 2, 3])).toBeNull(); // wrong length
    expect(normalizeHistogram(zeros())).toBeNull(); // all-zero → no signal
    expect(normalizeHistogram(zeros().map(() => "x"))).toBeNull();
  });

  it("never returns negatives or NaN buckets", () => {
    const stored = zeros();
    stored[1] = -4;
    stored[2] = Number.NaN;
    stored[3] = 5;
    const normalized = normalizeHistogram(stored)!;
    expect(normalized[1]).toBe(0);
    expect(normalized[2]).toBe(0);
    expect(normalized[3]).toBe(5);
  });

  it("does not mutate its input", () => {
    const stored = zeros();
    stored[12] = 2;
    const copy = [...stored];
    normalizeHistogram(stored);
    expect(stored).toEqual(copy);
  });
});
