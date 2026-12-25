import { expect, test } from "vitest";
import { commentSourceLabel } from "./comment-source-label";

test("labels only with enough agreement", () => {
  expect(commentSourceLabel(2, 0)).toBe("unclassified");
  expect(commentSourceLabel(3, 2)).toBe("unclassified");
  expect(commentSourceLabel(5, 0)).toBe("house");
  expect(commentSourceLabel(1, 9)).toBe("mouth");
  expect(commentSourceLabel(-1, 9)).toBe("unclassified");
});
