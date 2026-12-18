import { describe, expect, it } from "vitest";
import { quotePostgRESTFilterValue } from "./validators";

describe("quotePostgRESTFilterValue", () => {
  it("wraps ordinary and reserved values as one PostgREST operand", () => {
    for (const value of ["React", "a,b", "a.b", "a:b", "a*", "a(b)", "x.eq.1,y.eq.2", "not.and(a.eq.1)"]) {
      expect(quotePostgRESTFilterValue(value)).toBe(JSON.stringify(value));
    }
  });

  it("escapes embedded double quotes and backslashes", () => {
    for (const value of ['say "hi"', "back\\slash", 'a"b,c\\d']) {
      expect(quotePostgRESTFilterValue(value)).toBe(JSON.stringify(value));
    }
  });
});
