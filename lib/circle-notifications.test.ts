import { describe, expect, it } from "vitest";
import {
  CIRCLE_NOTIFICATION_NOTICE,
  CIRCLE_NOTIFICATION_OPTIONS,
  DEFAULT_CIRCLE_NOTIFICATION_LEVEL,
  normaliseCircleNotificationLevel,
  readCircleNotificationLevel,
  writeCircleNotificationLevel,
} from "./circle-notifications";

/**
 * The preference is device-local by design. These tests pin the parts that
 * matter: unknown values never leak into the UI, circles do not overwrite each
 * other, corrupt storage is survivable, and a refused write reports itself so
 * the UI cannot claim it saved.
 */

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    read: (key: string) => data.get(key) ?? null,
  };
}

const refusedStore = {
  getItem: () => null,
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

describe("circle notification preference", () => {
  it("defaults to all activity and keeps exactly three levels", () => {
    expect(DEFAULT_CIRCLE_NOTIFICATION_LEVEL).toBe("all");
    expect(CIRCLE_NOTIFICATION_OPTIONS.map((option) => option.level)).toEqual([
      "all",
      "highlights",
      "muted",
    ]);
  });

  it("normalises anything unknown to the default", () => {
    expect(normaliseCircleNotificationLevel("muted")).toBe("muted");
    expect(normaliseCircleNotificationLevel("everything")).toBe("all");
    expect(normaliseCircleNotificationLevel(undefined)).toBe("all");
    expect(normaliseCircleNotificationLevel(7)).toBe("all");
  });

  it("round-trips a choice without touching other Circles", () => {
    const store = memoryStore();
    expect(readCircleNotificationLevel("circle-1", store)).toBe("all");
    expect(writeCircleNotificationLevel("circle-1", "muted", store)).toBe(true);
    expect(writeCircleNotificationLevel("circle-2", "highlights", store)).toBe(true);
    expect(readCircleNotificationLevel("circle-1", store)).toBe("muted");
    expect(readCircleNotificationLevel("circle-2", store)).toBe("highlights");
    expect(readCircleNotificationLevel("circle-3", store)).toBe("all");
  });

  it("survives corrupt storage instead of throwing", () => {
    const corrupt = memoryStore({ "mindspool:circle-notifications": "{not json" });
    expect(readCircleNotificationLevel("circle-1", corrupt)).toBe("all");
    // An array is the wrong shape for the id map.
    const array = memoryStore({ "mindspool:circle-notifications": '["muted"]' });
    expect(readCircleNotificationLevel("circle-1", array)).toBe("all");
  });

  it("reports a refused write so the UI cannot claim success", () => {
    expect(writeCircleNotificationLevel("circle-1", "muted", refusedStore)).toBe(false);
    expect(readCircleNotificationLevel("circle-1", null)).toBe("all");
    expect(writeCircleNotificationLevel("circle-1", "muted", null)).toBe(false);
  });

  it("states the device-local scope in words the UI must show", () => {
    expect(CIRCLE_NOTIFICATION_NOTICE).toContain("Saved on this device only");
    expect(CIRCLE_NOTIFICATION_NOTICE).toContain("not connected");
  });
});
