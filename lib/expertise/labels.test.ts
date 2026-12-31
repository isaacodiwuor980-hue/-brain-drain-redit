import { describe, expect, it, test } from "vitest";
import { canonicalDomain, domainLabel, socialStyleLabel, trustRank, type EvidenceEvent } from "./labels";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const DAY = 86_400_000;
const events = (userId: string, n: number, verifiers: string[], spacing = 25, extra: Partial<EvidenceEvent> = {}): EvidenceEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    userId, domain: "gardening", type: "task_solution_verified", method: "human_adjudication", outcome: 1,
    verifiedBy: verifiers[i % verifiers.length], at: NOW - i * spacing * DAY, ...extra,
  }));
const seeds = new Set(["s1", "s2"]);

describe("domain labels", () => {
  test("becomes expert only after a sustained, multi-verifier record", () => {
    expect(domainLabel("u", "gardening", events("u", 16, ["s1", "s2"]), seeds, NOW)?.label).toBe("Expert in gardening");
    // Same volume inside two weeks is not "over time".
    expect(domainLabel("u", "gardening", events("u", 16, ["s1", "s2"], 1), seeds, NOW)?.level).toBe("contributor");
    expect(domainLabel("u", "gardening", events("u", 16, ["s1"]), seeds, NOW)?.level).toBe("contributor");
  });

  test("lapses when the evidence gets old", () => {
    const old = events("u", 16, ["s1", "s2"]).map((e) => ({ ...e, at: e.at - 1500 * DAY }));
    expect(domainLabel("u", "gardening", old, seeds, NOW)).toBeNull();
  });

  test("a ring of accounts vouching for each other earns nothing", () => {
    const ring = ["f0", "f1", "f2", "f3"];
    const all = ring.flatMap((u) => events(u, 20, ring.filter((v) => v !== u)));
    expect(trustRank(all, seeds).get("f0") ?? 0).toBe(0);
    for (const u of ring) expect(domainLabel(u, "gardening", all, seeds, NOW)).toBeNull();
  });

  test("trust flows to someone a seed verified, not to their twenty endorsees", () => {
    const all = [...events("x", 5, ["s1"]), ...Array.from({ length: 20 }, (_, i) => events(`f${i}`, 16, ["x"])).flat()];
    expect(trustRank(all, seeds).get("x")!).toBeGreaterThan(0.05);
    expect(domainLabel("f1", "gardening", all, seeds, NOW)).toBeNull();
  });

  test("medicine needs a verified credential as well as a record", () => {
    const med = events("u", 16, ["s1", "s2"], 25, { domain: "medicine" });
    expect(domainLabel("u", "medicine", med, seeds, NOW)?.level).toBe("contributor");
    expect(domainLabel("u", "medicine", med, new Set([...seeds, "u"]), NOW)?.label).toBe("Expert in medicine");
  });

  test("other spellings of a sensitive field need a credential too", () => {
    const med = events("u", 16, ["s1", "s2"], 25, { domain: "medical" });
    const label = domainLabel("u", canonicalDomain("Cardiology"), med, seeds, NOW);
    expect(label?.level).toBe("contributor");
    expect(label?.missing).toContain("a verified credential");
  });

  test("re-checking one source does not add up, and the latest result wins", () => {
    const same = events("u", 16, ["s1", "s2"]).map((e) => ({ ...e, sourceId: "one" }));
    expect(domainLabel("u", "gardening", same, seeds, NOW)).toBeNull();
  });

  test("debunked claims remove the label", () => {
    const bad = events("u", 8, ["s1", "s2"], 25, { type: "claim_resolution", resolution: "debunked" });
    expect(domainLabel("u", "gardening", [...events("u", 16, ["s1", "s2"]), ...bad], seeds, NOW)).toBeNull();
  });

  test("social style comes from the self-test score", () => {
    expect([1.5, 3, 4.5, undefined].map((v) => socialStyleLabel(v))).toEqual(["Introvert", "Ambivert", "Social", null]);
  });
});

describe("task scores", () => {
  test("failed tasks never earn a label", () => {
    expect(domainLabel("u", "gardening", events("u", 16, ["s1", "s2"], 25, { outcome: 0 }), seeds, NOW)).toBeNull();
  });
  test("an unscored task counts neither way", () => {
    expect(domainLabel("u", "gardening", events("u", 16, ["s1", "s2"], 25, { outcome: null }), seeds, NOW)).toBeNull();
  });
});

test("a 50/50 prediction is not counted as a failure", () => {
  const now = Date.UTC(2026, 11, 1), day = 86_400_000;
  const event = (i: number, type: "correction_accepted" | "prediction_resolved", ago: number) => ({
    userId: "u", domain: "math", type, method: "artifact_verified" as const, verifiedBy: i % 2 ? "s1" : "s2",
    sourceId: `x${i}`, at: now - ago * day, ...(type === "prediction_resolved" ? { probability: 0.5, outcome: 1 } : {}),
  });
  const record = Array.from({ length: 14 }, (_, i) => event(i, "correction_accepted", i * 20));
  const unsure = [1, 2, 3].map((i) => event(20 + i, "prediction_resolved", i));
  expect(domainLabel("u", "math", [...record, ...unsure], new Set(["s1", "s2"]), now)?.level).toBe("expert");
});

describe("evidence hardening", () => {
  it("does not let punctuation mint a second medical field", () => {
    for (const spelling of ["medicine.", "Medicine:", "medical..", "_health_"]) {
      expect(canonicalDomain(spelling)).toBe("medicine");
    }
  });
});

describe("proven results", () => {
  it("cannot be overwritten by one person's later judgement", () => {
    const proven = events("u", 16, ["s1", "s2"], 25, { method: "artifact_verified" })
      .map((e, i) => ({ ...e, sourceId: `task-${i}` }));
    const disputes = proven.map((e) => ({ ...e, method: "human_adjudication" as const, outcome: 0, verifiedBy: "s1", at: NOW }));
    expect(domainLabel("u", "gardening", [...proven, ...disputes], seeds, NOW)?.level).toBe("expert");
  });
});
