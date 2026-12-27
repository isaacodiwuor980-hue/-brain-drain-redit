/**
 * Take a structured, detached snapshot before an asynchronous IndexedDB open.
 *
 * Native structuredClone preserves the full IndexedDB value model. The small
 * fallback keeps the es2020 browser target usable for the plain records used
 * by Brain/Node imports and local state; unsupported fallback values fail
 * closed instead of being serialized into a lossy JSON copy.
 */
type SeenObjects = Map<object, unknown>;

function clonePlainValue<T>(value: T, seen: SeenObjects): T {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      throw new Error("Storage snapshots must be structured-cloneable.");
    }
    return value;
  }

  const source = value as unknown as object;
  const previous = seen.get(source);
  if (previous !== undefined) return previous as T;

  if (source instanceof Date) {
    const copy = new Date(source.getTime());
    seen.set(source, copy);
    return copy as T;
  }

  if (Array.isArray(source)) {
    const copy: unknown[] = [];
    seen.set(source, copy);
    for (const item of source) copy.push(clonePlainValue(item, seen));
    return copy as T;
  }

  if (source instanceof Map) {
    const map = source as Map<unknown, unknown>;
    const copy = new Map<unknown, unknown>();
    seen.set(source, copy);
    for (const [key, item] of map) {
      copy.set(clonePlainValue(key, seen), clonePlainValue(item, seen));
    }
    return copy as T;
  }

  if (source instanceof Set) {
    const set = source as Set<unknown>;
    const copy = new Set<unknown>();
    seen.set(source, copy);
    for (const item of set) copy.add(clonePlainValue(item, seen));
    return copy as T;
  }

  const prototype = Object.getPrototypeOf(source) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(
      "Storage snapshots must contain plain records when structuredClone is unavailable.",
    );
  }

  const copy = Object.create(prototype) as Record<string, unknown>;
  seen.set(source, copy);
  for (const key of Object.keys(source)) {
    copy[key] = clonePlainValue((source as Record<string, unknown>)[key], seen);
  }
  return copy as T;
}

/** Clone a value without retaining nested references to the caller's data. */
export function cloneStorageSnapshot<T>(value: T): T {
  if (typeof globalThis.structuredClone === "function") {
    return globalThis.structuredClone(value);
  }
  return clonePlainValue(value, new Map());
}
