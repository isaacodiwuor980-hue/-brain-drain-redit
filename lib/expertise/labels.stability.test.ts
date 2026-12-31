/** Labels over years: they must not flicker, and must not depend on row order. */
import { describe, expect, test } from "vitest";
import { domainLabel, type EvidenceEvent } from "./labels";

const DAY = 86_400_000;
const START = Date.parse("2022-01-01T00:00:00Z");
const seeds = new Set(["s1", "s2"]);
const steady = (everyDays: number, n: number): EvidenceEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    userId: "u", domain: "gardening", type: "task_solution_verified", method: "human_adjudication", outcome: 1,
    verifiedBy: i % 2 ? "s1" : "s2", sourceId: `c${i}`, at: START + i * everyDays * DAY,
  }));
const history = (events: EvidenceEvent[], days: number) =>
  Array.from({ length: Math.floor(days / 3) }, (_, i) => domainLabel("u", "gardening", events, seeds, START + i * 3 * DAY)?.level ?? "none");
const changes = (levels: string[]) => levels.filter((l, i) => i && l !== levels[i - 1]).length;

describe("label stability", () => {
  test("a steady contributor moves up and stays, at any pace", () => {
    for (let everyDays = 14; everyDays <= 90; everyDays++) {
      const events = steady(everyDays, Math.floor(1460 / everyDays));
      // At most none -> contributor -> expert while work continues.
      expect(changes(history(events, 1400)), `every ${everyDays} days`).toBeLessThanOrEqual(2);
    }
  });

  test("an inactive expert steps down once and does not bounce back", () => {
    const levels = history(steady(25, 30), 3000);
    expect(levels).toContain("expert");
    expect(levels.at(-1)).toBe("none");
    expect(changes(levels)).toBe(4);
  });

  test("row order does not matter", () => {
    const events = steady(30, 40);
    const at = START + 1300 * DAY;
    const first = domainLabel("u", "gardening", events, seeds, at);
    expect(domainLabel("u", "gardening", [...events].reverse(), seeds, at)).toEqual(first);
  });
});
