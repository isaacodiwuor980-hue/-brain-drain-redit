import { openDB } from "./db";

// Account-scoped browser controls. Cloud records and other tracking services
// are not controlled here. Existing rows are retained unless the user explicitly
// clears this account's activity.
const KEY_PREFIX = "local-analytics-control-v1:";
export const LOCAL_ANALYTICS_CHANGE = "brain-builder-local-analytics-change";

interface Control { enabled: boolean; epoch: number }
interface StoredEvent {
  id: string;
  __localOwnerId?: string;
  __sourceId?: string;
  [key: string]: unknown;
}

let activeOwnerId: string | null = null;
let ownerConfigured = false;

/** Called by AuthProvider whenever the resolved account changes. */
export function setLocalAnalyticsOwner(ownerId: string | null): void {
  if (ownerConfigured && activeOwnerId === ownerId) return;
  activeOwnerId = ownerId;
  ownerConfigured = true;
  changed();
}

export function getLocalAnalyticsOwner(): string | null {
  // Before AuthProvider resolves an identity, collection is fail-closed.
  return ownerConfigured ? activeOwnerId : null;
}

function resolveOwner(explicitOwner?: string | null): string | null {
  return explicitOwner !== undefined ? explicitOwner : getLocalAnalyticsOwner();
}

function controlKey(ownerId: string): string {
  return `${KEY_PREFIX}${encodeURIComponent(ownerId)}`;
}

function readControl(value: unknown): Control {
  if (value && typeof value === "object" && "enabled" in value && "epoch" in value &&
      typeof value.enabled === "boolean" && typeof value.epoch === "number" &&
      Number.isSafeInteger(value.epoch) && value.epoch >= 0) {
    return { enabled: value.enabled, epoch: value.epoch };
  }
  // Missing, corrupt, or inherited browser-wide settings are not consent.
  return { enabled: false, epoch: 0 };
}

function loadControl(store: IDBObjectStore, key: string, done: (control: Control) => void) {
  const request = store.get(key);
  request.onsuccess = () => done(readControl(request.result));
}

function changed() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LOCAL_ANALYTICS_CHANGE));
  try { localStorage.setItem(LOCAL_ANALYTICS_CHANGE, `${Date.now()}-${Math.random()}`); } catch { /* Other tabs will check storage before writes. */ }
}

export async function getLocalAnalyticsControl(ownerId?: string | null): Promise<Control> {
  const owner = resolveOwner(ownerId);
  if (!owner) return { enabled: false, epoch: 0 };
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("settings", "readonly");
    let control: Control = { enabled: false, epoch: 0 };
    loadControl(tx.objectStore("settings"), controlKey(owner), value => { control = value; });
    tx.oncomplete = () => resolve(control);
    tx.onerror = () => reject(tx.error ?? new Error("Could not read activity preference"));
    tx.onabort = () => reject(tx.error ?? new Error("Could not read activity preference"));
  });
}

export async function setLocalAnalyticsEnabled(enabled: boolean, ownerId?: string | null): Promise<void> {
  const owner = resolveOwner(ownerId);
  if (!owner) throw new Error("Sign in before changing local activity consent.");
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    // Include the event store so consent changes serialize with writes/clears.
    const tx = db.transaction(["settings", "analytics_events"], "readwrite");
    const store = tx.objectStore("settings");
    loadControl(store, controlKey(owner), current => {
      store.put({ id: controlKey(owner), enabled, epoch: current.epoch + (current.enabled === enabled ? 0 : 1) });
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not save activity preference"));
    tx.onabort = () => reject(tx.error ?? new Error("Could not save activity preference"));
  });
  changed();
}

export async function clearLocalAnalytics(ownerId?: string | null): Promise<void> {
  const owner = resolveOwner(ownerId);
  if (!owner) throw new Error("Sign in before clearing local activity.");
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["settings", "analytics_events"], "readwrite");
    const store = tx.objectStore("settings");
    loadControl(store, controlKey(owner), current => {
      store.put({ id: controlKey(owner), enabled: current.enabled, epoch: current.epoch + 1 });
      // Never clear the shared store: another account may have rows here.
      const request = tx.objectStore("analytics_events").openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const value = cursor.value as StoredEvent | null;
        if (value && typeof value === "object" && value.__localOwnerId === owner) cursor.delete();
        cursor.continue();
      };
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not clear activity"));
    tx.onabort = () => reject(tx.error ?? new Error("Could not clear activity"));
  });
  changed();
}

export async function recordLocalAnalytics<T extends { id: string }>(
  event: T,
  ownerId?: string | null,
): Promise<number | null> {
  const owner = resolveOwner(ownerId);
  if (!owner || !event || typeof event.id !== "string" || event.id.length === 0) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    let epoch: number | null = null;
    const tx = db.transaction(["settings", "analytics_events"], "readwrite");
    loadControl(tx.objectStore("settings"), controlKey(owner), control => {
      if (!control.enabled) return;
      epoch = control.epoch;
      const sourceId = event.id;
      tx.objectStore("analytics_events").put({
        ...event,
        // Namespacing the key prevents equal IDs in two accounts from
        // overwriting or deleting one another.
        id: `${encodeURIComponent(owner)}:${sourceId}`,
        __localOwnerId: owner,
        __sourceId: sourceId,
      } satisfies StoredEvent);
    });
    tx.oncomplete = () => resolve(epoch);
    tx.onerror = () => reject(tx.error ?? new Error("Could not save activity"));
    tx.onabort = () => reject(tx.error ?? new Error("Could not save activity"));
  });
}

/** Internal storage view used for owner-safe retention pruning. */
export async function getLocalAnalyticsRecords<T extends { id: string }>(
  ownerId?: string | null,
): Promise<T[]> {
  const owner = resolveOwner(ownerId);
  if (!owner) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const values: T[] = [];
    const tx = db.transaction(["settings", "analytics_events"], "readonly");
    loadControl(tx.objectStore("settings"), controlKey(owner), control => {
      if (!control.enabled) return;
      const request = tx.objectStore("analytics_events").getAll();
      request.onsuccess = () => {
        values.push(...(request.result as T[]).filter((value) => {
          const record = value as unknown as StoredEvent | null;
          return Boolean(record && typeof record === "object" && record.__localOwnerId === owner);
        }));
      };
    });
    tx.oncomplete = () => resolve(values);
    tx.onerror = () => reject(tx.error ?? new Error("Could not read activity"));
    tx.onabort = () => reject(tx.error ?? new Error("Could not read activity"));
  });
}

export async function getVisibleAnalyticsEvents<T>(ownerId?: string | null): Promise<T[]> {
  const records = await getLocalAnalyticsRecords<StoredEvent>(ownerId);
  return records.map((record) => {
    const { __localOwnerId: _owner, __sourceId: sourceId, ...event } = record;
    return { ...event, id: typeof sourceId === "string" ? sourceId : record.id } as T;
  });
}
