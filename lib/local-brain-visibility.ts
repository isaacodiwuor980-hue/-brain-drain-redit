import type { Brain } from "./types";

/**
 * Shared visibility filter for device-local Brains.
 *
 * Extracted from `hooks/use-database.ts` so the owner-scoped local search
 * reader (`lib/local-search.ts`) applies exactly the same rule as the Library
 * list: seeded preview content hidden outside development, and legacy sample
 * Brains never surfaced to accounts.
 */
const LEGACY_DEVELOPMENT_BRAIN_TITLES = new Set([
  "Solar Panel Installation Expert",
  "Medical Triage - Fever Pathway",
]);

export function isVisibleLocalBrain(brain: Brain): boolean {
  return import.meta.env.DEV ||
    (brain.isDevelopmentSample !== true && !LEGACY_DEVELOPMENT_BRAIN_TITLES.has(brain.title));
}
