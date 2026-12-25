import { expect, test } from "vitest";
import { canonicalTag, tagVariants } from "./tags";

test("needs and offers for the same topic meet", () => {
  expect(canonicalTag("math_help")).toBe(canonicalTag("maths_tutoring"));
  expect(canonicalTag("mentorship")).toBe(canonicalTag("mentoring"));
  // Different things stay different.
  expect(canonicalTag("farming_seeds")).not.toBe(canonicalTag("farming"));
  expect(canonicalTag("tutoring")).toBe("tutoring");
  expect(tagVariants(["math_help"])).toEqual(expect.arrayContaining(["math", "maths", "math_tutoring"]));
});
