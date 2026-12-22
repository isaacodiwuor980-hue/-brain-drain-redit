import type { NoteBackground } from "@/lib/types";

/**
 * Readable backgrounds for note posts.
 *
 * A note is mostly long-form reading, so the author can pick a surface that is
 * easier on the eye than a plain card. Every option is a light surface in light
 * mode and a dark one in dark mode, which keeps the normal foreground colour
 * legible in both — the text colour is never overridden.
 *
 * Class strings are written out in full (not composed at runtime) so Tailwind's
 * scanner emits them.
 */
export interface NoteBackgroundOption {
  key: NoteBackground;
  label: string;
  /** One-line description used as the control's hint. */
  hint: string;
  /** Applied to the note surface; empty for the default card. */
  surfaceClass: string;
  /** Small swatch shown in the picker. */
  swatchClass: string;
}

export const NOTE_BACKGROUNDS: readonly NoteBackgroundOption[] = [
  {
    key: "default",
    label: "Default",
    hint: "The standard card",
    surfaceClass: "",
    swatchClass: "bg-card border border-border",
  },
  {
    key: "parchment",
    label: "Parchment",
    hint: "Warm, low glare",
    surfaceClass:
      "rounded-[16px] border p-3 bg-amber-50 border-amber-200 dark:bg-amber-950/40 dark:border-amber-900/60",
    swatchClass: "bg-amber-100 border border-amber-300 dark:bg-amber-900",
  },
  {
    key: "sage",
    label: "Sage",
    hint: "Soft green",
    surfaceClass:
      "rounded-[16px] border p-3 bg-emerald-50 border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-900/60",
    swatchClass: "bg-emerald-100 border border-emerald-300 dark:bg-emerald-900",
  },
  {
    key: "dusk",
    label: "Dusk",
    hint: "Cool grey",
    surfaceClass:
      "rounded-[16px] border p-3 bg-slate-100 border-slate-300 dark:bg-slate-800/60 dark:border-slate-700",
    swatchClass: "bg-slate-200 border border-slate-400 dark:bg-slate-700",
  },
] as const;

const BY_KEY = new Map<string, NoteBackgroundOption>(
  NOTE_BACKGROUNDS.map((option) => [option.key, option]),
);

/** True only for one of the known keys — used to validate stored/remote values. */
export function isNoteBackground(value: unknown): value is NoteBackground {
  return typeof value === "string" && BY_KEY.has(value);
}

/**
 * Resolve any stored value to an option. Unknown, missing or legacy values fall
 * back to the default surface rather than rendering a broken card.
 */
export function noteBackgroundOption(value?: string | null): NoteBackgroundOption {
  const option = typeof value === "string" ? BY_KEY.get(value) : undefined;
  return option ?? (BY_KEY.get("default") as NoteBackgroundOption);
}

/** Convenience for render sites: the class string for a stored value. */
export function noteSurfaceClass(value?: string | null): string {
  return noteBackgroundOption(value).surfaceClass;
}
