/**
 * Onboarding value-moment measurement (audit experiment E6), local-only.
 *
 * Telemetry ingestion (/api/events) is deliberately paused until privacy and
 * retention review, so these measurements NEVER leave the device: they are
 * stored in localStorage under a `mindspool-local-` key, clearly labelled
 * local (AGENTS.md), bounded, and expose no per-user vector to any server.
 * When an owner-approved telemetry sink exists, this store is the collection
 * point; until then it supports on-device debugging and honest reporting.
 *
 * Measures: onboarding start → first Brain in the library (ms), completion
 * and skip counts. Once-only semantics: the first-brain delta records once.
 */
export interface OnboardingMetrics {
  startedAt: number | null;
  firstBrainMs: number | null;
  /** Distinguishes "recorded as unknown" from "not recorded yet". */
  firstBrainRecorded: boolean;
  completions: number;
  skips: number;
}

export const ONBOARDING_METRICS_KEY = "mindspool-local-onboarding-metrics";

const EMPTY: OnboardingMetrics = { startedAt: null, firstBrainMs: null, firstBrainRecorded: false, completions: 0, skips: 0 };

function readRaw(storage: Pick<Storage, "getItem">): OnboardingMetrics {
  try {
    const raw = storage.getItem(ONBOARDING_METRICS_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<OnboardingMetrics>;
    return {
      startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : null,
      firstBrainMs: typeof parsed.firstBrainMs === "number" ? parsed.firstBrainMs : null,
      firstBrainRecorded: parsed.firstBrainRecorded === true,
      completions: typeof parsed.completions === "number" ? parsed.completions : 0,
      skips: typeof parsed.skips === "number" ? parsed.skips : 0,
    };
  } catch {
    return { ...EMPTY };
  }
}

function writeRaw(storage: Pick<Storage, "setItem">, value: OnboardingMetrics): void {
  try {
    storage.setItem(ONBOARDING_METRICS_KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable/full: metrics must never break the product.
  }
}

export function readOnboardingMetrics(
  storage: Pick<Storage, "getItem"> = window.localStorage,
): OnboardingMetrics {
  return readRaw(storage);
}

export function markOnboardingStarted(
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
  now = Date.now(),
): void {
  const m = readRaw(storage);
  writeRaw(storage, { ...m, startedAt: m.startedAt ?? now });
}

/** Records the onboarding-start → first-brain delta exactly once. */
export function markFirstBrainCreated(
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
  now = Date.now(),
): void {
  const m = readRaw(storage);
  if (m.firstBrainRecorded) return;
  const delta = m.startedAt !== null ? Math.max(0, now - m.startedAt) : null;
  writeRaw(storage, { ...m, firstBrainMs: delta, firstBrainRecorded: true });
}

export function markOnboardingCompleted(
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): void {
  const m = readRaw(storage);
  writeRaw(storage, { ...m, completions: m.completions + 1 });
}

export function markOnboardingSkipped(
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): void {
  const m = readRaw(storage);
  writeRaw(storage, { ...m, skips: m.skips + 1 });
}
