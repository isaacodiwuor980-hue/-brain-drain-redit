import { afterEach, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, openDB, resetDBConnection } from "./db";

afterEach(() => { resetDBConnection(); vi.unstubAllGlobals(); });
it("upgrades a synthetic v19 database without replacing old stores or records", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const old = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("brainBuilder", 19);
    request.onupgradeneeded = () => {
      const brains = request.result.createObjectStore("brains", { keyPath: "id" });
      brains.put({ id: "synthetic", title: "Preserve me" });
      request.result.createObjectStore("nodes", { keyPath: "id" }).put({ id: "node", brain_id: "synthetic" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  old.close();
  const updated = await openDB();
  // Version-agnostic: additive stores keep landing in later versions, and this
  // test is about preservation of old records, not a pinned schema number.
  expect(updated.version).toBeGreaterThanOrEqual(21);
  expect(await idb.getAllStrict("brains")).toEqual([{ id: "synthetic", title: "Preserve me" }]);
  expect(await idb.getAllStrict("nodes")).toEqual([{ id: "node", brain_id: "synthetic" }]);
  expect(updated.objectStoreNames.contains("library_entries")).toBe(true);
  expect(updated.transaction("library_entries").objectStore("library_entries").indexNames.contains("roomId")).toBe(true);
  // v22 added saved_posts without touching the v19 stores above.
  expect(updated.objectStoreNames.contains("saved_posts")).toBe(true);
  expect(updated.transaction("saved_posts").objectStore("saved_posts").indexNames.contains("ownerId")).toBe(true);

  await idb.putAllStrict("saved_posts", [
    { id: "alice:p1", ownerId: "alice", postId: "p1", savedAt: 10, snapshot: { content: "A", createdAt: 1 } },
    { id: "bob:p2", ownerId: "bob", postId: "p2", savedAt: 20, snapshot: { content: "B", createdAt: 2 } },
  ]);
  const aliceOnly = await idb.getAllByIndexStrict<{ id: string; ownerId: string }>("saved_posts", "ownerId", "alice");
  expect(aliceOnly).toHaveLength(1);
  expect(aliceOnly[0].id).toBe("alice:p1");

  resetDBConnection();
  vi.stubGlobal("indexedDB", undefined);
  await expect(idb.getAllByIndexStrict("saved_posts", "ownerId", "alice")).rejects.toThrow();
});
