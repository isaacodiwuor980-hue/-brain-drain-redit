import { describe, expect, it } from "vitest";
import { appendLocalBugReport } from "./bug-report-storage";

const report = {
  id: "bug-1",
  description: "Feed did not load",
  severity: "high",
  status: "saved_locally",
};

describe("appendLocalBugReport", () => {
  it("creates a local report list when storage is empty", () => {
    expect(JSON.parse(appendLocalBugReport(null, report))).toEqual([report]);
  });

  it("appends without overwriting earlier local reports", () => {
    const previous = [{ id: "bug-0", description: "Old report" }];
    expect(JSON.parse(appendLocalBugReport(JSON.stringify(previous), report))).toEqual([
      ...previous,
      report,
    ]);
  });

  it("preserves unreadable storage instead of replacing it with an empty list", () => {
    expect(() => appendLocalBugReport("{invalid-json", report)).toThrow(
      "Saved bug reports cannot be read.",
    );
  });

  it("rejects a valid JSON value that is not a report array", () => {
    expect(() => appendLocalBugReport(JSON.stringify({ report: "old" }), report)).toThrow(
      "Saved bug reports have an invalid format.",
    );
  });
});
