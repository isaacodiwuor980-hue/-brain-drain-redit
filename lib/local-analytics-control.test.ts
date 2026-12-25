import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import {
  clearLocalAnalytics,
  getLocalAnalyticsControl,
  getVisibleAnalyticsEvents,
  recordLocalAnalytics,
  setLocalAnalyticsEnabled,
  setLocalAnalyticsOwner,
} from "./local-analytics-control";

const OWNER = "owner-a";
const OTHER = "owner-b";
const event = { id: "event-1", createdAt: 1 };

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  setLocalAnalyticsOwner(OWNER);
});

afterEach(() => {
  setLocalAnalyticsOwner(null);
  resetDBConnection();
  vi.unstubAllGlobals();
});

describe("account-scoped browser activity controls", () => {
  it("requires explicit consent instead of defaulting missing settings on", async () => {
    expect((await getLocalAnalyticsControl()).enabled).toBe(false);
    expect(await recordLocalAnalytics(event)).toBeNull();
    expect(await getVisibleAnalyticsEvents()).toEqual([]);

    await setLocalAnalyticsEnabled(true);
    expect((await getLocalAnalyticsControl()).enabled).toBe(true);
    expect(await recordLocalAnalytics(event)).not.toBeNull();
    expect(await getVisibleAnalyticsEvents()).toEqual([event]);
  });

  it("honors an earlier saved-off preference until explicitly enabled", async () => {
    await idb.putStrict("settings", { id: "privacy-settings", dataCollection: false });
    expect((await getLocalAnalyticsControl()).enabled).toBe(false);
    expect(await recordLocalAnalytics(event)).toBeNull();
    await setLocalAnalyticsEnabled(true);
    expect(await recordLocalAnalytics(event)).not.toBeNull();
  });

  it("stops recording and hides saved activity while off without deleting it", async () => {
    await setLocalAnalyticsEnabled(true);
    await recordLocalAnalytics(event);
    await setLocalAnalyticsEnabled(false);
    expect(await recordLocalAnalytics({ id: "event-2", createdAt: 2 })).toBeNull();
    expect(await getVisibleAnalyticsEvents()).toEqual([]);
    expect(await idb.getAllStrict("analytics_events")).toHaveLength(1);
    await setLocalAnalyticsEnabled(true);
    expect(await getVisibleAnalyticsEvents()).toEqual([event]);
  });

  it("clears only the active account and preserves the other account's rows", async () => {
    await setLocalAnalyticsEnabled(true);
    await recordLocalAnalytics(event);
    setLocalAnalyticsOwner(OTHER);
    await setLocalAnalyticsEnabled(true);
    await recordLocalAnalytics({ ...event, createdAt: 2 });
    expect(await getVisibleAnalyticsEvents()).toEqual([{ ...event, createdAt: 2 }]);

    setLocalAnalyticsOwner(OWNER);
    await clearLocalAnalytics();
    expect(await getVisibleAnalyticsEvents()).toEqual([]);
    const remaining = await idb.getAllStrict("analytics_events");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ __localOwnerId: OTHER });

    setLocalAnalyticsOwner(OTHER);
    expect(await getVisibleAnalyticsEvents()).toEqual([{ ...event, createdAt: 2 }]);
  });

  it("serializes writes with disabling and clearing", async () => {
    await setLocalAnalyticsEnabled(true);
    await Promise.all([
      recordLocalAnalytics(event),
      setLocalAnalyticsEnabled(false),
      clearLocalAnalytics(),
      recordLocalAnalytics({ id: "late", createdAt: 2 }),
    ]);
    expect(await getVisibleAnalyticsEvents()).toEqual([]);
    expect(await idb.getAllStrict("analytics_events")).toEqual([]);
  });

  it("reports storage failure rather than claiming success", async () => {
    resetDBConnection();
    vi.stubGlobal("indexedDB", undefined);
    await expect(setLocalAnalyticsEnabled(false)).rejects.toMatchObject({ name: "SecurityError" });
    await expect(clearLocalAnalytics()).rejects.toMatchObject({ name: "SecurityError" });
  });

  it("fails closed without an active owner and on corrupt control data", async () => {
    setLocalAnalyticsOwner(null);
    expect((await getLocalAnalyticsControl()).enabled).toBe(false);
    expect(await recordLocalAnalytics(event)).toBeNull();
    await expect(setLocalAnalyticsEnabled(true)).rejects.toThrow(/sign in/i);

    setLocalAnalyticsOwner(OWNER);
    await idb.putStrict("settings", {
      id: "local-analytics-control-v1:owner-a",
      enabled: "yes",
      epoch: 0,
    });
    expect((await getLocalAnalyticsControl()).enabled).toBe(false);
  });
});
