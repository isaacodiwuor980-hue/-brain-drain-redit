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

test("reads through leading phrases and website design", () => {
  expect(canonicalTag("teaching_math")).toBe("math");
  expect(canonicalTag("help_with_math")).toBe("math");
  expect(canonicalTag("website_design")).toBe("web_design");
  expect(canonicalTag("teaching")).toBe("teaching");
  expect(tagVariants(["math"])).toContain("teaching_maths");
});
