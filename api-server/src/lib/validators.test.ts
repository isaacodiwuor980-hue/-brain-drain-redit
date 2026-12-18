import { describe, expect, it } from "vitest";
import { cleanPostgRESTEqualityValue, escapePostgRESTLikePattern } from "./validators";

describe("escapePostgRESTLikePattern", () => {
  it("leaves ordinary text unchanged", () => {
    expect(escapePostgRESTLikePattern("React")).toBe("React");
    expect(escapePostgRESTLikePattern("Backend Engineer")).toBe("Backend Engineer");
  });

  it("escapes SQL LIKE wildcards so they match literally", () => {
    // `_` matches any single character and `%` matches any sequence unless
    // escaped; both are legitimate characters a user may search for.
    expect(escapePostgRESTLikePattern("u_")).toBe("u\\_");
    expect(escapePostgRESTLikePattern("100%")).toBe("100\\%");
    expect(escapePostgRESTLikePattern("a\\b")).toBe("a\\\\b");
  });

  it("escapes PostgREST's `*` placeholder, which it translates to `%`", () => {
    // PostgREST maps `*` to `%` before SQL. An escaped `\*` becomes `\%`,
    // which SQL LIKE treats as a literal percent sign.
    expect(escapePostgRESTLikePattern("*")).toBe("\\*");
    expect(escapePostgRESTLikePattern("a*b")).toBe("a\\*b");
  });

  it("keeps PostgREST filter-tree punctuation inside the value", () => {
    // Top-level simple-operator operands are sent as one bound parameter by
    // URLSearchParams; an escape never removes a character, so the user's
    // text round-trips literally.
    for (const value of ["a,b", "a.b", "not.and(x.eq.1)", "a:b", "a(b)", "x,y,z"]) {
      expect(escapePostgRESTLikePattern(value)).toBe(value);
    }
  });
});

describe("cleanPostgRESTEqualityValue", () => {
  it("trims surrounding whitespace and removes control characters", () => {
    expect(cleanPostgRESTEqualityValue("  React  ")).toBe("React");
    expect(cleanPostgRESTEqualityValue("A\u0000B\nC")).toBe("ABC");
  });

  it("does not add quoting (top-level eq operands are verbatim)", () => {
    // Wrapping in `"…"` would make `eq."X"` compare against literal quotes:
    // PostgREST's parser does not unquote simple-operator operands
    // (pSingleVal = many anyChar; PostgREST issue #1943 is still open).
    expect(cleanPostgRESTEqualityValue("AUTOMOTIVE")).toBe("AUTOMOTIVE");
    expect(cleanPostgRESTEqualityValue("A,B")).toBe("A,B");
  });
});
