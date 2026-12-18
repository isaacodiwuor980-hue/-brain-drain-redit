import { describe, expect, it } from "vitest";
import { quotePostgRESTFilterValue } from "./validators";

describe("quotePostgRESTFilterValue", () => {
  it("wraps a plain value in double quotes", () => {
    expect(quotePostgRESTFilterValue("React")).toBe('"React"');
  });

  it("keeps PostgREST reserved characters inside one quoted operand", () => {
    // Per the PostgREST URL grammar, `,` `.` `:` `*` `(` `)` must be wrapped
    // in double quotes or they are interpreted as filter syntax.
    for (const value of ["a,b", "a.b", "a:b", "a*", "a(b)", "x.eq.1,y.eq.2", "not.and(a.eq.1)"]) {
      const quoted = quotePostgRESTFilterValue(value);
      expect(quoted.startsWith('"')).toBe(true);
      expect(quoted.endsWith('"')).toBe(true);
      // The only unescaped quotes are the outer pair — nothing can break out.
      expect(quoted.slice(1, -1).replace(/\\\\/g, "").replace(/\\"/g, "")).not.toContain('"');
    }
  });

  it("escapes embedded double quotes and backslashes", () => {
    expect(quotePostgRESTFilterValue('say "hi"')).toBe('"say \\"hi\\""');
    expect(quotePostgRESTFilterValue("back\\slash")).toBe('"back\\\\slash"');
  });

  it("never leaves an unescaped closing quote inside the value", () => {
    const quoted = quotePostgRESTFilterValue('a"b,c');
    expect(quoted).toBe('"a\\"b,c"');
    // Removing escaped sequences leaves no stray quote before the final one.
    const inner = quoted.slice(1, -1);
    expect(inner.replace(/\\./g, "")).not.toContain('"');
  });
});
