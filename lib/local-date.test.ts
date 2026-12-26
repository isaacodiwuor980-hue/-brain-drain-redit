import { format } from "date-fns";
import { describe, expect, it } from "vitest";
import { formatLocalDate, parseLocalDateInput } from "./local-date";

describe("local-date helpers", () => {
  it("formats local calendar dates without UTC day shift", () => {
    const lateEveningLocal = new Date(2026, 11, 25, 23, 45, 0, 0);
    expect(formatLocalDate(lateEveningLocal)).toBe("2026-12-25");
    expect(formatLocalDate(lateEveningLocal.getTime())).toBe("2026-12-25");
  });

  it("parses YYYY-MM-DD to local noon so date-fns format round-trips the exact day", () => {
    const parsed = parseLocalDateInput("2026-12-25");
    expect(parsed).toBeTypeOf("number");
    expect(format(parsed!, "yyyy-MM-dd")).toBe("2026-12-25");
    expect(formatLocalDate(parsed!)).toBe("2026-12-25");
  });

  it("rejects empty or invalid calendar inputs instead of silently coercing", () => {
    expect(parseLocalDateInput("")).toBeUndefined();
    expect(parseLocalDateInput("   ")).toBeUndefined();
    expect(parseLocalDateInput("2026-02-30")).toBeUndefined();
    expect(parseLocalDateInput("not-a-date")).toBeUndefined();
    expect(() => formatLocalDate(Number.NaN)).toThrow(RangeError);
  });
});
