/**
 * Per-Circle notification preference.
 *
 * Scope, stated plainly because it matters: this is a **device-local**
 * preference. Nothing is delivered — there is no push or email transport in
 * this build — so the value is recorded next to the Circle's own settings and
 * applied only where this device reads it. It is never written to the server,
 * and the UI says so instead of implying a subscription exists.
 */

export type CircleNotificationLevel = "all" | "highlights" | "muted";

export interface CircleNotificationOption {
  level: CircleNotificationLevel;
  label: string;
  description: string;
}

/** Ordered as the menu renders them; "all" is the default. */
export const CIRCLE_NOTIFICATION_OPTIONS: readonly CircleNotificationOption[] = [
  {
    level: "all",
    label: "All activity",
    description: "Posting, check-ins and join requests are listed with this Circle.",
  },
  {
    level: "highlights",
    label: "Highlights",
    description: "Only the items that need a steward's attention.",
  },
  {
    level: "muted",
    label: "Muted",
    description: "This Circle is kept quiet in your own lists.",
  },
];

export const DEFAULT_CIRCLE_NOTIFICATION_LEVEL: CircleNotificationLevel = "all";

/** Shown wherever the preference is editable. Never soften this copy. */
export const CIRCLE_NOTIFICATION_NOTICE =
  "Saved on this device only. Push and email delivery are not connected, so nothing is sent.";

const STORAGE_KEY = "mindspool:circle-notifications";

type Store = Pick<Storage, "getItem" | "setItem">;

function deviceStore(): Store | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    // Storage can be blocked entirely (private mode, denied cookies).
    return null;
  }
}

export function isCircleNotificationLevel(value: unknown): value is CircleNotificationLevel {
  return CIRCLE_NOTIFICATION_OPTIONS.some((option) => option.level === value);
}

/** Coerces anything to a level we can render; unknown values mean "all". */
export function normaliseCircleNotificationLevel(value: unknown): CircleNotificationLevel {
  return isCircleNotificationLevel(value) ? value : DEFAULT_CIRCLE_NOTIFICATION_LEVEL;
}

function readMap(store: Store | null): Record<string, unknown> {
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    // Corrupt JSON is treated as "nothing stored yet" rather than throwing.
    return {};
  }
}

export function readCircleNotificationLevel(
  circleId: string,
  store: Store | null = deviceStore(),
): CircleNotificationLevel {
  return normaliseCircleNotificationLevel(readMap(store)[circleId]);
}

/** Returns true when the write landed; false when storage refused it. */
export function writeCircleNotificationLevel(
  circleId: string,
  level: CircleNotificationLevel,
  store: Store | null = deviceStore(),
): boolean {
  if (!store) return false;
  const next = { ...readMap(store), [circleId]: normaliseCircleNotificationLevel(level) };
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    // Quota or blocked storage: the caller reports that it was not saved.
    return false;
  }
}
