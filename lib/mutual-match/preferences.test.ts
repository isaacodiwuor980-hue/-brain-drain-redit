import { describe, expect, it } from "vitest";
import { cleanDna, cleanLanguages, dnaSimilarity } from "./preferences";
import { computeMatchScore, explainMatch, type MatchInputs } from "./score";

const base: MatchInputs = {
  myOffers: ["maize"], myNeeds: ["transport"], theirOffers: ["transport"], theirNeeds: ["maize"],
  myOcean: null, theirOcean: null, myCommVector: null, theirCommVector: null,
  myHourlyActivity: null, theirHourlyActivity: null,
  myH3Res8: null, theirH3Res8: null, h3GridDistance: null, sameRegion: false,
  myTrust: 0.5, theirTrust: 0.5,
};

describe("match preferences", () => {
  it("drops unknown languages and answers", () => {
    expect(cleanLanguages(["sw", "xx", "sw", 4, "en"])).toEqual(["sw", "en"]);
    expect(cleanDna({ bond: "talk", setting: "moon", extra: "1" })).toEqual({ bond: "talk" });
  });

  it("needs two answers in common before comparing DNA", () => {
    expect(dnaSimilarity({ bond: "talk" }, { bond: "talk" })).toBeNull();
    expect(dnaSimilarity({ bond: "talk", setting: "pair" }, { bond: "talk", setting: "crowd" })).toBe(0.5);
  });

  it("lowers a match only when both named languages and none is shared", () => {
    const plain = computeMatchScore(base).score;
    expect(computeMatchScore({ ...base, myLanguages: ["sw"] }).score).toBe(plain);
    expect(computeMatchScore({ ...base, myLanguages: ["sw"], theirLanguages: ["fr"] }).score).toBeCloseTo(plain * 0.85);
    const shared = computeMatchScore({ ...base, myLanguages: ["sw"], theirLanguages: ["sw", "en"] });
    expect(shared.score).toBe(plain);
    expect(explainMatch(shared, "Amina")).toContain("You both speak Kiswahili");
  });

  it("ranks matching friendship DNA higher", () => {
    const dna = { bond: "talk", setting: "pair" };
    const alike = computeMatchScore({ ...base, myDna: dna, theirDna: dna }).score;
    const unlike = computeMatchScore({ ...base, myDna: dna, theirDna: { bond: "fun", setting: "crowd" } }).score;
    expect(alike).toBeGreaterThan(unlike);
  });
});
