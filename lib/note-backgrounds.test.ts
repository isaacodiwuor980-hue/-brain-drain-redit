import { describe, expect, it } from "vitest";

import {
  NOTE_BACKGROUNDS,
  isNoteBackground,
  noteBackgroundOption,
  noteSurfaceClass,
} from "./note-backgrounds";

describe("note backgrounds", () => {
  it("offers a default plus three distinct reading surfaces", () => {
    expect(NOTE_BACKGROUNDS.map((option) => option.key)).toEqual([
      "default",
      "parchment",
      "sage",
      "dusk",
    ]);
    const surfaces = NOTE_BACKGROUNDS.map((option) => option.surfaceClass);
    expect(new Set(surfaces).size).toBe(surfaces.length);
    // Default renders no extra classes so legacy notes look unchanged.
    expect(noteSurfaceClass("default")).toBe("");
  });

  it("gives every non-default surface a light and a dark variant", () => {
    for (const option of NOTE_BACKGROUNDS.filter((item) => item.key !== "default")) {
      expect(option.surfaceClass).toContain("dark:");
      expect(option.surfaceClass).toContain("border");
      expect(option.label.length).toBeGreaterThan(0);
      expect(option.hint.length).toBeGreaterThan(0);
      expect(option.swatchClass.length).toBeGreaterThan(0);
    }
  });

  it("recognises only known keys", () => {
    expect(isNoteBackground("parchment")).toBe(true);
    expect(isNoteBackground("default")).toBe(true);
    expect(isNoteBackground("neon")).toBe(false);
    expect(isNoteBackground(undefined)).toBe(false);
    expect(isNoteBackground(7)).toBe(false);
  });

  it("falls back to the default surface for missing or unknown values", () => {
    expect(noteBackgroundOption(undefined).key).toBe("default");
    expect(noteBackgroundOption(null).key).toBe("default");
    expect(noteBackgroundOption("neon").key).toBe("default");
    expect(noteBackgroundOption("sage").key).toBe("sage");
    expect(noteSurfaceClass("sage")).toContain("bg-emerald-50");
  });
});
