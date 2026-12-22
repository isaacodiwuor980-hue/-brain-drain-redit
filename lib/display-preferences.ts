/**
 * display-preferences.ts — device-local display and accessibility preferences.
 *
 * These are presentation-only choices: they change how this browser renders the
 * app and are stored on this device, nothing more. No value here grants access,
 * hides data or is sent anywhere, so they are written to `localStorage` and
 * applied as `data-*` attributes on `<html>` (see the rules in `index.css`).
 *
 * Reads are defensive: private-mode failures, corrupt JSON and unknown values all
 * fall back to the documented default instead of throwing during boot.
 */

export const DISPLAY_PREFERENCES_KEY = "mindspool-display-preferences";

export type TextScale = "default" | "large";
export type ContrastMode = "default" | "high";

export interface DisplayPreferences {
  /** Suppress transitions and animations (vestibular safety). */
  reduceMotion: boolean;
  /** Larger root font size for the whole app. */
  textScale: TextScale;
  /** Stronger borders and secondary text. */
  contrast: ContrastMode;
}

export const DEFAULT_DISPLAY_PREFERENCES: DisplayPreferences = {
  reduceMotion: false,
  textScale: "default",
  contrast: "default",
};

function isTextScale(value: unknown): value is TextScale {
  return value === "default" || value === "large";
}

function isContrast(value: unknown): value is ContrastMode {
  return value === "default" || value === "high";
}

/** Read the stored preferences, falling back per field on anything unusable. */
export function readDisplayPreferences(): DisplayPreferences {
  try {
    const raw = localStorage.getItem(DISPLAY_PREFERENCES_KEY);
    if (!raw) return { ...DEFAULT_DISPLAY_PREFERENCES };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_DISPLAY_PREFERENCES };
    const record = parsed as Record<string, unknown>;
    return {
      reduceMotion:
        typeof record.reduceMotion === "boolean"
          ? record.reduceMotion
          : DEFAULT_DISPLAY_PREFERENCES.reduceMotion,
      textScale: isTextScale(record.textScale)
        ? record.textScale
        : DEFAULT_DISPLAY_PREFERENCES.textScale,
      contrast: isContrast(record.contrast)
        ? record.contrast
        : DEFAULT_DISPLAY_PREFERENCES.contrast,
    };
  } catch {
    return { ...DEFAULT_DISPLAY_PREFERENCES };
  }
}

/**
 * Merge `patch` into the stored preferences and persist the result.
 *
 * Returns the value that was stored. When browser storage is unavailable the
 * caller still receives the merged value so the control can reflect the choice,
 * and the returned preferences are *not* claimed as saved — the Settings UI
 * reports that honestly.
 */
export function writeDisplayPreferences(patch: Partial<DisplayPreferences>): {
  preferences: DisplayPreferences;
  stored: boolean;
} {
  const preferences: DisplayPreferences = { ...readDisplayPreferences(), ...patch };
  let stored: boolean;
  try {
    localStorage.setItem(DISPLAY_PREFERENCES_KEY, JSON.stringify(preferences));
    stored = true;
  } catch {
    stored = false;
  }
  return { preferences, stored };
}

function resolveRoot(root?: HTMLElement | null): HTMLElement | null {
  if (root !== undefined) return root;
  return typeof document === "undefined" ? null : document.documentElement;
}

/**
 * Write the preferences onto the document element.
 *
 * Non-default values set an attribute; default values remove it, so the DOM
 * carries no "off" markers and CSS only needs to handle the enabled cases.
 */
export function applyDisplayPreferences(
  preferences: DisplayPreferences = readDisplayPreferences(),
  root: HTMLElement | null = resolveRoot(),
): void {
  if (!root || typeof root.setAttribute !== "function") return;

  const toggle = (attribute: string, enabled: boolean, value: string) => {
    if (enabled) root.setAttribute(attribute, value);
    else root.removeAttribute(attribute);
  };

  toggle("data-reduce-motion", preferences.reduceMotion, "on");
  toggle("data-text-scale", preferences.textScale !== "default", preferences.textScale);
  toggle("data-contrast", preferences.contrast !== "default", preferences.contrast);
}

/** Apply from storage — used at boot before the first paint. */
export function applyStoredDisplayPreferences(root?: HTMLElement | null): DisplayPreferences {
  const preferences = readDisplayPreferences();
  applyDisplayPreferences(preferences, root);
  return preferences;
}
