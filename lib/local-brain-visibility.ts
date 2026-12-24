import type { Brain } from "./types";

/** Keep Search and Library on the same local sample-visibility rule. */
const LEGACY_DEVELOPMENT_BRAIN_TITLES = new Set([
  "Solar Panel Installation Expert",
  "Medical Triage - Fever Pathway",
]);

export function isVisibleLocalBrain(brain: Brain): boolean {
  return import.meta.env.DEV ||
    (brain.isDevelopmentSample !== true && !LEGACY_DEVELOPMENT_BRAIN_TITLES.has(brain.title));
}
