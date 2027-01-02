/**
 * Circle rules and the if-then auto-moderator.
 *
 * A steward writes rules, then adds "if this happens, do that" checks. Every
 * check is linked to a rule, so a person who is stopped is told which rule and
 * why. Circles are device-only today, so this runs and is stored on this
 * device; enforcing it for other people needs the shared Circle service.
 */

export interface CircleRule {
  id: string;
  title: string;
  details: string;
}

export const TRIGGERS = [
  { id: "link", label: "the post has a link", input: null },
  { id: "words", label: "the post uses any of these words", input: "text" },
  { id: "new_account", label: "the account is younger than (hours)", input: "number" },
  { id: "rate", label: "someone already posted this many times in an hour", input: "number" },
  { id: "repeat", label: "the same text was already posted", input: null },
  { id: "shouting", label: "the post is written mostly in CAPITALS", input: null },
] as const;

export const ACTIONS = [
  { id: "warn", label: "post it, but remind them of the rule" },
  { id: "block", label: "do not post it" },
  { id: "pause", label: "do not post it and pause their posting (days)" },
] as const;

export type TriggerId = (typeof TRIGGERS)[number]["id"];
export type ActionId = (typeof ACTIONS)[number]["id"];

export interface AutoModCheck {
  id: string;
  ruleId: string;
  trigger: TriggerId;
  /** Words (comma separated) or a number, depending on the trigger. */
  value: string;
  action: ActionId;
  days: number;
  enabled: boolean;
}

export interface CircleModeration {
  rules: CircleRule[];
  checks: AutoModCheck[];
}

export interface PostFacts {
  text: string;
  now: number;
  accountCreatedAt?: number;
  /** This person's earlier posts in this Circle. */
  history: { at: number; text: string }[];
}

export interface Verdict {
  outcome: "allow" | "warn" | "block" | "pause";
  reason?: string;
  rule?: CircleRule;
  pausedUntil?: number;
}

export const MAX_RULES = 15;
export const MAX_CHECKS = 30;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LINK = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|io|co|ke|app|info|xyz|me|ly)\b/i;

const normalise = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/** Returns why the check matched, or null when it does not apply. */
function matches(check: AutoModCheck, facts: PostFacts): string | null {
  const count = Number(check.value);
  switch (check.trigger) {
    case "link":
      return LINK.test(facts.text) ? "Your post contains a link." : null;
    case "words": {
      const text = ` ${normalise(facts.text).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
      const hit = check.value
        .split(",")
        .map((word) => normalise(word).replace(/[^\p{L}\p{N}]+/gu, " ").trim())
        .filter(Boolean)
        .find((word) => text.includes(` ${word} `));
      return hit ? `Your post uses “${hit}”.` : null;
    }
    case "new_account":
      return count > 0 && facts.accountCreatedAt !== undefined && facts.now - facts.accountCreatedAt < count * HOUR
        ? `Your account is less than ${count} hours old.`
        : null;
    case "rate":
      return count > 0 && facts.history.filter((post) => facts.now - post.at < HOUR).length >= count
        ? `You have already posted ${count} times in the last hour.`
        : null;
    case "repeat": {
      const text = normalise(facts.text);
      return text && facts.history.some((post) => normalise(post.text) === text)
        ? "You have already posted this text."
        : null;
    }
    case "shouting": {
      const letters = facts.text.match(/\p{L}/gu) ?? [];
      const capitals = facts.text.match(/\p{Lu}/gu) ?? [];
      return letters.length >= 12 && capitals.length / letters.length > 0.7
        ? "Your post is mostly in capital letters."
        : null;
    }
  }
}

const SEVERITY: Record<ActionId, number> = { warn: 1, block: 2, pause: 3 };

/** The strictest matching check wins. */
export function evaluatePost(config: CircleModeration, facts: PostFacts): Verdict {
  let best: { check: AutoModCheck; reason: string } | null = null;
  for (const check of config.checks) {
    if (!check.enabled || !config.rules.some((rule) => rule.id === check.ruleId)) continue;
    const reason = matches(check, facts);
    if (!reason) continue;
    const stricter =
      !best ||
      SEVERITY[check.action] > SEVERITY[best.check.action] ||
      (check.action === "pause" && best.check.action === "pause" && check.days > best.check.days);
    if (stricter) best = { check, reason };
  }
  if (!best) return { outcome: "allow" };
  const { check, reason } = best;
  return {
    outcome: check.action,
    reason,
    rule: config.rules.find((rule) => rule.id === check.ruleId),
    pausedUntil: check.action === "pause" ? facts.now + Math.max(1, check.days) * DAY : undefined,
  };
}

// ── Storage on this device ─────────────────────────────────────────────────

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const MODERATION_CHANGED_EVENT = "mindspool:circle-moderation";

export function loadModeration(circleId: string): CircleModeration {
  const saved = read<Partial<CircleModeration>>(`mindspool:circle-mod:${circleId}`, {});
  return {
    rules: Array.isArray(saved.rules) ? saved.rules : [],
    checks: Array.isArray(saved.checks) ? saved.checks : [],
  };
}

export function saveModeration(circleId: string, config: CircleModeration): boolean {
  const saved = write(`mindspool:circle-mod:${circleId}`, config);
  if (saved && typeof window !== "undefined") window.dispatchEvent(new Event(MODERATION_CHANGED_EVENT));
  return saved;
}

/** Records when this device first saw the account, for the account-age check. */
export function firstSeen(userId: string, now = Date.now()): number {
  const key = `mindspool:first-seen:${userId}`;
  const saved = read<number | null>(key, null);
  if (typeof saved === "number") return saved;
  write(key, now);
  return now;
}

const pausePrefix = (circleId: string) => `mindspool:circle-pause:${circleId}:`;

function activePauseKeys(circleId: string, now: number): string[] {
  try {
    return Object.keys(localStorage).filter(
      (key) => key.startsWith(pausePrefix(circleId)) && (read<{ until: number } | null>(key, null)?.until ?? 0) > now,
    );
  } catch {
    return [];
  }
}

export function hasActivePause(circleId: string, now = Date.now()): boolean {
  return activePauseKeys(circleId, now).length > 0;
}

/** A moderator can end a pause early. */
export function liftPauses(circleId: string): void {
  try {
    for (const key of activePauseKeys(circleId, Date.now())) localStorage.removeItem(key);
    window.dispatchEvent(new Event(MODERATION_CHANGED_EVENT));
  } catch {
    // Storage is blocked, so no pause could have been saved either.
  }
}

export interface ModerationDecision extends Verdict {
  message?: string;
}

const describe = (verdict: Verdict) =>
  `${verdict.reason} Rule: ${verdict.rule?.title ?? "Circle rule"}.`;

/**
 * Run the Circle's checks before a post is saved. Records the post when it is
 * allowed, and the pause when one is given.
 */
export function moderateCirclePost(input: {
  circleId: string;
  userId: string;
  text: string;
  now?: number;
}): ModerationDecision {
  const { circleId, userId, text } = input;
  const now = input.now ?? Date.now();
  const pauseKey = `${pausePrefix(circleId)}${userId}`;
  const historyKey = `mindspool:circle-history:${circleId}:${userId}`;

  const pause = read<{ until: number; message: string } | null>(pauseKey, null);
  if (pause && pause.until > now) {
    return {
      outcome: "pause",
      pausedUntil: pause.until,
      message: `Your posting here is paused until ${new Date(pause.until).toLocaleString()}. ${pause.message}`,
    };
  }

  const config = loadModeration(circleId);
  const history = read<PostFacts["history"]>(historyKey, []);
  const verdict = evaluatePost(config, { text, now, history, accountCreatedAt: firstSeen(userId, now) });

  if (verdict.outcome === "allow" || verdict.outcome === "warn") {
    write(historyKey, [...history, { at: now, text: text.slice(0, 500) }].slice(-50));
  }
  if (verdict.outcome === "allow") return verdict;

  let message = describe(verdict);
  if (verdict.outcome === "pause" && verdict.pausedUntil) {
    write(pauseKey, { until: verdict.pausedUntil, message });
    message = `${message} Your posting here is paused until ${new Date(verdict.pausedUntil).toLocaleString()}.`;
  }
  return { ...verdict, message };
}
