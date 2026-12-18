import { describe, expect, it } from "vitest";
import {
  markFirstBrainCreated,
  markOnboardingCompleted,
  markOnboardingSkipped,
  markOnboardingStarted,
  ONBOARDING_METRICS_KEY,
  readOnboardingMetrics,
} from "../lib/onboarding-metrics";

function fakeStorage(): {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
} {
  const data = new Map<string, string>();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("onboarding value-moment measurement (E6, local-only)", () => {
  it("uses a labelled-local key and records the start → first-brain delta once", () => {
    expect(ONBOARDING_METRICS_KEY.startsWith("mindspool-local-")).toBe(true);
    const storage = fakeStorage();
    markOnboardingStarted(storage, 1000);
    markFirstBrainCreated(storage, 6000);
    markFirstBrainCreated(storage, 99_999); // second brain must not re-record
    const m = readOnboardingMetrics(storage);
    expect(m.startedAt).toBe(1000);
    expect(m.firstBrainMs).toBe(5000);
  });

  it("counts completions and skips without ever holding identity", () => {
    const storage = fakeStorage();
    markOnboardingCompleted(storage);
    markOnboardingCompleted(storage);
    markOnboardingSkipped(storage);
    const m = readOnboardingMetrics(storage);
    expect(m.completions).toBe(2);
    expect(m.skips).toBe(1);
    expect(JSON.stringify(m)).not.toMatch(/user|email|id/i);
  });

  it("treats a first brain without an onboarding start as an unknown delta", () => {
    const storage = fakeStorage();
    markFirstBrainCreated(storage, 5000);
    expect(readOnboardingMetrics(storage).firstBrainMs).toBeNull();
    // Once recorded as unknown, it stays recorded (once-only semantics).
    markOnboardingStarted(storage, 6000);
    markFirstBrainCreated(storage, 9000);
    expect(readOnboardingMetrics(storage).firstBrainMs).toBeNull();
  });
});
