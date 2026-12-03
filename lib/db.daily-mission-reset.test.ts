import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";

const owner = "daily-owner";
const otherOwner = "other-owner";
const mission = (localOwnerId = owner) => ({
  id: "daily-mission",
  localOwnerId,
  title: "Daily practice",
  description: "",
  category: "Learning" as const,
  status: "active" as const,
  progress: 100,
  xpReward: 0,
  createdAt: 1,
  repeatsDaily: true,
  lastDailyReset: "2026-12-02",
});
const milestone = (id: string, localOwnerId = owner) => ({
  id,
  localOwnerId,
  missionId: "daily-mission",
  title: id,
  completed: true,
  completedAt: 100,
  order: 0,
  notes: "Keep this note",
});

afterEach(() => {
  resetDBConnection();
  vi.unstubAllGlobals();
});

describe("atomic daily mission reset", () => {
  it("resets the parent and owned milestone completion state in one durable transaction", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("missions", mission());
    await idb.putStrict("milestones", milestone("owned-milestone"));
    await idb.putStrict("milestones", milestone("foreign-milestone", otherOwner));

    await expect(idb.resetOwnedDailyMission("daily-mission", owner, "2026-12-03")).resolves.toBe(true);

    expect(await idb.get("missions", "daily-mission")).toMatchObject({
      localOwnerId: owner, progress: 0, lastDailyReset: "2026-12-03",
    });
    expect(await idb.get("milestones", "owned-milestone")).toMatchObject({
      completed: false, completedAt: undefined, notes: "Keep this note",
    });
    expect(await idb.get("milestones", "foreign-milestone")).toMatchObject({
      completed: true, completedAt: 100, localOwnerId: otherOwner,
    });
  });

  it("refuses an account that does not own the mission", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("missions", mission(otherOwner));
    await expect(idb.resetOwnedDailyMission("daily-mission", owner, "2026-12-03"))
      .rejects.toThrow(/not found for the active account/i);
    expect(await idb.get("missions", "daily-mission")).toMatchObject({
      localOwnerId: otherOwner, progress: 100, lastDailyReset: "2026-12-02",
    });
  });

  it("does not reset an already-reset or non-daily mission", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("missions", { ...mission(), repeatsDaily: false });
    await expect(idb.resetOwnedDailyMission("daily-mission", owner, "2026-12-03")).resolves.toBe(false);
    expect(await idb.get("missions", "daily-mission")).toMatchObject({ progress: 100 });
  });

  it("rejects a blocked store instead of reporting a successful reset", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(idb.resetOwnedDailyMission("daily-mission", owner, "2026-12-03"))
      .rejects.toMatchObject({ name: "SecurityError" });
  });
});
