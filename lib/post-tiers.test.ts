import { expect, test } from "vitest";
import { POST_TIER_WEIGHTS } from "./post-tiers";

test("weights match the product contract", () => {
  expect(POST_TIER_WEIGHTS).toEqual({ mouth: 0, lunch: 1 / 3, house: 2 / 3, life: 1 });
});
