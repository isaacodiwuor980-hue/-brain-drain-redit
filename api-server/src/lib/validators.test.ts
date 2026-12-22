import { describe, expect, it } from "vitest";
import { cleanPostgRESTEqualityValue, escapePostgRESTLikePattern } from "./validators";

describe("PostgREST operand helpers", () => {
  it("escapes SQL LIKE and PostgREST wildcard characters for literal matching", () => {
    expect(escapePostgRESTLikePattern("100%_a*b\\c")).toBe("100\\%\\_a\\*b\\\\c");
  });

  it("removes control characters and trims equality operands without adding quotes", () => {
    expect(cleanPostgRESTEqualityValue("  ENG\u0000\n&=x  ")).toBe("ENG&=x");
  });
});
