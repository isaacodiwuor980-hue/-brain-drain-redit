/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_DISPLAY_PREFERENCES,
  DISPLAY_PREFERENCES_KEY,
  applyDisplayPreferences,
  applyStoredDisplayPreferences,
  readDisplayPreferences,
  writeDisplayPreferences,
} from "./display-preferences";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-reduce-motion");
  document.documentElement.removeAttribute("data-text-scale");
  document.documentElement.removeAttribute("data-contrast");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("display preferences", () => {
  it("defaults to motion on, default text scale and default contrast", () => {
    expect(readDisplayPreferences()).toEqual(DEFAULT_DISPLAY_PREFERENCES);
    expect(readDisplayPreferences()).toEqual({
      reduceMotion: false,
      textScale: "default",
      contrast: "default",
    });
  });

  it("persists a change and merges later patches", () => {
    const first = writeDisplayPreferences({ reduceMotion: true });
    expect(first.stored).toBe(true);
    expect(first.preferences).toEqual({ ...DEFAULT_DISPLAY_PREFERENCES, reduceMotion: true });

    const second = writeDisplayPreferences({ textScale: "large" });
    expect(second.preferences).toEqual({
      reduceMotion: true,
      textScale: "large",
      contrast: "default",
    });
    expect(readDisplayPreferences()).toEqual(second.preferences);
  });

  it("falls back to defaults when the stored value is corrupt or unknown", () => {
    localStorage.setItem(DISPLAY_PREFERENCES_KEY, "{not json");
    expect(readDisplayPreferences()).toEqual(DEFAULT_DISPLAY_PREFERENCES);

    localStorage.setItem(
      DISPLAY_PREFERENCES_KEY,
      JSON.stringify({ reduceMotion: "yes", textScale: "huge", contrast: 42 }),
    );
    expect(readDisplayPreferences()).toEqual(DEFAULT_DISPLAY_PREFERENCES);

    localStorage.setItem(
      DISPLAY_PREFERENCES_KEY,
      JSON.stringify({ reduceMotion: true, textScale: "large", contrast: "high" }),
    );
    expect(readDisplayPreferences()).toEqual({
      reduceMotion: true,
      textScale: "large",
      contrast: "high",
    });
  });

  it("reports storage failure instead of pretending the choice was saved", () => {
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error("blocked");
        },
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0,
      },
    });
    try {
      const result = writeDisplayPreferences({ contrast: "high" });
      expect(result.stored).toBe(false);
      expect(result.preferences.contrast).toBe("high");
      // Nothing is readable back, so the UI must not claim it was saved.
      expect(readDisplayPreferences().contrast).toBe("default");
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
    }
  });

  it("sets attributes only for enabled preferences", () => {
    applyDisplayPreferences({ reduceMotion: true, textScale: "large", contrast: "high" });
    const root = document.documentElement;
    expect(root.getAttribute("data-reduce-motion")).toBe("on");
    expect(root.getAttribute("data-text-scale")).toBe("large");
    expect(root.getAttribute("data-contrast")).toBe("high");

    applyDisplayPreferences({ reduceMotion: false, textScale: "default", contrast: "default" });
    expect(root.hasAttribute("data-reduce-motion")).toBe(false);
    expect(root.hasAttribute("data-text-scale")).toBe(false);
    expect(root.hasAttribute("data-contrast")).toBe(false);
  });

  it("applies what is stored at boot", () => {
    localStorage.setItem(
      DISPLAY_PREFERENCES_KEY,
      JSON.stringify({ reduceMotion: true, textScale: "default", contrast: "high" }),
    );
    const applied = applyStoredDisplayPreferences();
    expect(applied.reduceMotion).toBe(true);
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe("on");
    expect(document.documentElement.getAttribute("data-contrast")).toBe("high");
    expect(document.documentElement.hasAttribute("data-text-scale")).toBe(false);
  });

  it("is a no-op without a document element and never throws", () => {
    expect(() => applyDisplayPreferences(DEFAULT_DISPLAY_PREFERENCES, null)).not.toThrow();
  });
});
