/** Real exchanges, checked end to end through the same steps the API takes. */
import { describe, expect, it } from "vitest";
import { normalizeMatchTags } from "../match-tags";
import { computeMatchScore, withCustomers, type MatchInputs } from "./score";
import { canonicalTags, tagVariants } from "./tags";

type Person = { offers: string[]; needs: string[] };
const tags = (list: string[]) => canonicalTags(normalizeMatchTags(list));
const NONE = {
  myOcean: null, theirOcean: null, myCommVector: null, theirCommVector: null,
  myHourlyActivity: null, theirHourlyActivity: null, myH3Res8: null, theirH3Res8: null,
  h3GridDistance: null, myTrust: 0.5, theirTrust: 0.5,
};
function match(a: Person, b: Person) {
  const inputs: MatchInputs = {
    ...NONE, myOffers: tags(a.offers), myNeeds: tags(a.needs), theirOffers: tags(b.offers), theirNeeds: tags(b.needs),
  };
  const exchange = withCustomers(inputs.myOffers, inputs.myNeeds, inputs.theirOffers, inputs.theirNeeds);
  return {
    ...computeMatchScore(inputs),
    aGets: inputs.myNeeds.filter((t) => exchange.theirOffers.includes(t)),
    bGets: inputs.theirNeeds.filter((t) => exchange.myOffers.includes(t)),
  };
}

describe("two-way exchanges people actually type", () => {
  it.each<[string, Person, Person]>([
    ["business and customer", { offers: ["Catering"], needs: ["Customers"] }, { offers: [], needs: ["catering"] }],
    ["shop and wholesale buyer", { offers: ["maize"], needs: ["wholesale buyer"] }, { offers: [], needs: ["Maize"] }],
    ["designer and client", { offers: ["web design"], needs: ["clients"] }, { offers: ["accounting"], needs: ["website design"] }],
    ["farmer and trader", { offers: ["selling maize"], needs: ["delivery"] }, { offers: ["deliveries"], needs: ["looking for maize"] }],
    ["student and teacher", { offers: ["web dev"], needs: ["math help"] }, { offers: ["maths tutoring"], needs: ["web-development"] }],
    ["plural spellings", { offers: ["seeds"], needs: ["repairs"] }, { offers: ["repair"], needs: ["seed"] }],
  ])("%s", (_name, a, b) => {
    const ab = match(a, b);
    const ba = match(b, a);
    expect(ab.isMutual).toBe(true);
    expect(ba.isMutual).toBe(true);
    expect(ab.score).toBeCloseTo(ba.score);
    expect(ab.aGets).toEqual(ba.bGets);
    expect(ab.score).toBeGreaterThan(match(a, { offers: [], needs: [] }).score);
  });
});

describe("no false matches", () => {
  it("does not call someone a customer unless they need what you sell", () => {
    const business = { offers: ["catering"], needs: ["customers"] };
    const stranger = { offers: ["photography"], needs: ["math"] };
    expect(match(business, stranger)).toMatchObject({ isMutual: false, aGets: [], bGets: [] });
  });

  it("two businesses that only want customers do not match each other", () => {
    const a = { offers: ["catering"], needs: ["customers"] };
    const b = { offers: ["design"], needs: ["customers"] };
    expect(match(a, b)).toMatchObject({ isMutual: false, aGets: [], bGets: [] });
  });

  it("one-way help is never labelled two-way", () => {
    expect(match({ offers: ["cooking"], needs: [] }, { offers: [], needs: ["cooking"] }).isMutual).toBe(false);
  });

  it("keeps words that only look plural", () => {
    expect(tags(["business", "physics", "analysis", "news", "glass"])).toEqual(["business", "physics", "analysis", "news", "glass"]);
  });

  it("finds every accepted spelling in the database query", () => {
    for (const typed of ["customers", "client", "buyers", "wholesale_buyer", "seeds", "deliveries", "web-design"]) {
      const [topic] = tags([typed]);
      expect(tagVariants([topic])).toContain(typed);
    }
  });
});

describe("accuracy against an independent check", () => {
  it("says two-way exactly when each side has something the other asked for, in both directions", () => {
    const words = ["math", "farming", "catering", "design", "repairs", "cooking"];
    let seed = 7;
    const pick = () => words.filter(() => (seed = (seed * 48271) % 2147483647) % 4 === 0);
    for (let i = 0; i < 2000; i++) {
      const a = { offers: pick(), needs: pick() };
      const b = { offers: pick(), needs: pick() };
      const expected = a.offers.some((t) => tags(b.needs).includes(tags([t])[0])) &&
        b.offers.some((t) => tags(a.needs).includes(tags([t])[0]));
      expect(match(a, b).isMutual).toBe(expected);
      expect(match(b, a).score).toBeCloseTo(match(a, b).score);
    }
  });
});
