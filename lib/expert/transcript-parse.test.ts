import { describe, expect, it } from "vitest";
import { parseTranscript, summarizeTranscript } from "./transcript-parse";

describe("parseTranscript", () => {
  it("parses expert, interviewer and source lines with stable ids", () => {
    const r = parseTranscript(
      [
        "[interviewer] Walk me through the first thing you check.",
        "[expert] If the patient is not breathing, I start the emergency protocol.",
        "[source triage-protocol.pdf p12] Breathing but unresponsive requires escalation.",
      ].join("\n"),
    );
    expect(r.errors).toEqual([]);
    expect(r.snippets.map((s) => s.id)).toEqual(["t1", "t2", "t3"]);
    expect(r.snippets.map((s) => s.speaker)).toEqual(["interviewer", "expert", "source"]);
    expect(r.snippets[2].sourceRef).toEqual({ kind: "file", id: "triage-protocol.pdf", page: 12 });
  });

  it("treats http sources as urls and allows a missing page", () => {
    const r = parseTranscript("[source https://example.gov/protocol] Always check the airway.");
    expect(r.errors).toEqual([]);
    expect(r.snippets[0].sourceRef).toEqual({ kind: "url", id: "https://example.gov/protocol" });
  });

  it("ignores comments and blank lines and records the case heading", () => {
    const r = parseTranscript(
      ["# recorded 2026-12-17", "", "## case: case-2019-04", "[expert] I just know this one.", ""].join("\n"),
    );
    expect(r.errors).toEqual([]);
    expect(r.snippets).toHaveLength(1);
    expect(r.caseId).toBe("case-2019-04");
  });

  it("reports unknown speakers, empty text and oversized lines without guessing", () => {
    const r = parseTranscript(
      [
        "[nurse] Mislabelled speech must not become evidence.",
        "[expert]   ",
        `[expert] ${"x".repeat(4001)}`,
        "[expert] Valid line.",
      ].join("\n"),
    );
    expect(r.errors.map((e) => e.reason)).toEqual(["unknown_speaker", "empty_text", "too_long"]);
    // Ids stay stable per accepted line, not per raw line number.
    expect(r.snippets.map((s) => s.id)).toEqual(["t1"]);
    expect(r.snippets[0].text).toBe("Valid line.");
  });

  it("is case-insensitive on the speaker tag", () => {
    const r = parseTranscript("[EXPERT] Loud typing still counts.");
    expect(r.errors).toEqual([]);
    expect(r.snippets[0].speaker).toBe("expert");
  });

  it("strips a byte-order mark instead of failing the first tag", () => {
    const r = parseTranscript("\uFEFF[expert] First line after the BOM.");
    expect(r.errors).toEqual([]);
    expect(r.snippets[0]).toMatchObject({ id: "t1", speaker: "expert" });
  });

  it("handles Windows line endings and keeps text intact", () => {
    const r = parseTranscript("[expert] one\r\n[interviewer] two\r\n");
    expect(r.errors).toEqual([]);
    expect(r.snippets.map((s) => s.text)).toEqual(["one", "two"]);
  });

  it("keeps filenames containing 'p' + digits whole and pages need a space", () => {
    const r = parseTranscript("[source safety-report-p12-final.pdf] Wear gloves.");
    expect(r.errors).toEqual([]);
    // "-p12" has no space before it, so it is part of the name, not a page.
    expect(r.snippets[0].sourceRef).toEqual({ kind: "file", id: "safety-report-p12-final.pdf" });
    const withPage = parseTranscript("[source safety report p12] Wear gloves.");
    expect(withPage.snippets[0].sourceRef).toEqual({
      kind: "file",
      id: "safety report",
      page: 12,
    });
  });

  it("reports a blank source label as bad_source_ref, not an unknown speaker", () => {
    const r = parseTranscript("[source   ] The transcriber forgot the document name.");
    expect(r.errors.map((e) => e.reason)).toEqual(["bad_source_ref"]);
    expect(r.snippets).toHaveLength(0);
  });

  it("treats a bare [source] tag as a source line without a document reference", () => {
    const r = parseTranscript("[source] Cited verbally, reference to be added.");
    expect(r.errors).toEqual([]);
    expect(r.snippets[0]).toMatchObject({ speaker: "source" });
    expect(r.snippets[0].sourceRef).toBeUndefined();
  });
});

describe("summarizeTranscript", () => {
  it("counts contributions per speaker", () => {
    const r = parseTranscript(
      ["[expert] one", "[expert] two", "[interviewer] q", "[source doc.pdf p1] ref"].join("\n"),
    );
    expect(summarizeTranscript(r.snippets)).toEqual({
      total: 4,
      bySpeaker: { expert: 2, interviewer: 1, source: 1 },
      withSourceRefs: 1,
    });
  });
});
