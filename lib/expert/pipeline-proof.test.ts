import { describe, expect, it } from "vitest";
import { runPipelineProof, type PipelineReport } from "./pipeline-proof";
import { SAMPLE_INTERVIEWS } from "./sample-interviews";

// One run per interview, shared across the assertions below.
const reports = new Map<string, Promise<PipelineReport>>();
const reportFor = (id: string): Promise<PipelineReport> => {
  const interview = SAMPLE_INTERVIEWS.find((i) => i.id === id);
  if (!interview) throw new Error(`unknown interview: ${id}`);
  let r = reports.get(id);
  if (!r) {
    r = runPipelineProof(interview);
    reports.set(id, r);
  }
  return r;
};

describe("expert pipeline proof (phase 2)", () => {
  it("covers 20 sample interviews across 5 domains and 4 flow variants", () => {
    expect(SAMPLE_INTERVIEWS).toHaveLength(20);
    expect(new Set(SAMPLE_INTERVIEWS.map((i) => i.domain)).size).toBe(5);
    expect(new Set(SAMPLE_INTERVIEWS.map((i) => i.id)).size).toBe(20);
    expect(new Set(SAMPLE_INTERVIEWS.map((i) => i.variant)).size).toBe(4);
  });

  it("runs every interview with all pipeline invariants intact", async () => {
    for (const interview of SAMPLE_INTERVIEWS) {
      const r = await reportFor(interview.id);
      expect(r.probeReasons, interview.id).toEqual(interview.probes.map((p) => p.expectReason));
      expect(
        r.overwriteProbeReasons,
        interview.id,
      ).toEqual(interview.overwriteProbes.map((p) => p.expectReason));
      expect(r.checks, interview.id).toEqual({
        allAiContentCited: true,
        evidenceFromExpertOrSourceOnly: true,
        noPendingNodes: true,
        noDroppedLinks: true,
        validatorClean: true,
        ready: true,
        honestyNotePresent: true,
      });
      expect(r.gapAskCodes, interview.id).toEqual(interview.expectedAskCodes);
      expect(r.interviewerDone, interview.id).toBe(true);
      expect(r.remainingGaps, interview.id).toEqual([]);
      expect(r.build.pendingCount, interview.id).toBe(0);
      expect(r.build.summary, interview.id).toEqual({ errors: 0, warnings: 0, ready: true });
      // Every confirmed node carries provenance in the sidecar.
      for (const node of r.build.nodes) {
        expect(r.build.provenance[node.id], `${interview.id}:${node.id}`).toBeDefined();
      }
    }
  });

  it("keeps every AI-drafted node traceable to expert or source evidence", async () => {
    for (const interview of SAMPLE_INTERVIEWS) {
      const r = await reportFor(interview.id);
      const speakers = new Map(interview.transcript.map((t) => [t.id, t.speaker]));
      for (const [nodeId, p] of Object.entries(r.build.provenance)) {
        if (p.origin !== "ai_draft") continue;
        expect(p.evidenceSnippetIds.length, `${interview.id}:${nodeId}`).toBeGreaterThan(0);
        const cited = p.evidenceSnippetIds.map((id) => speakers.get(id));
        expect(
          cited.every((s) => s !== undefined),
          `${interview.id}:${nodeId} cites transcript snippets only`,
        ).toBe(true);
        expect(
          cited.some((s) => s === "expert" || s === "source"),
          `${interview.id}:${nodeId} cites expert or source speech`,
        ).toBe(true);
      }
    }
  });

  it("reports replay agreement on the given cases only, with honest sample flags", async () => {
    for (const interview of SAMPLE_INTERVIEWS) {
      const r = await reportFor(interview.id);
      expect(r.replay.total, interview.id).toBe(interview.expectedReplay.total);
      expect(r.replay.matches, interview.id).toBe(interview.expectedReplay.matches);
      expect(r.replay.mismatches + r.replay.incomplete + r.replay.invalid, interview.id).toBe(
        interview.expectedReplay.total - interview.expectedReplay.matches,
      );
      expect(r.replay.sufficient, interview.id).toBe(interview.expectedReplay.sufficient);
      expect(r.replay.agreement, interview.id).toBeCloseTo(
        r.replay.matches / r.replay.total,
        10,
      );
      expect(r.replay.note, interview.id).toMatch(/not a probability of truth/i);
    }
    // v3 interviews run on 8 cases — below MIN_CASES_FOR_CLAIM — so they must
    // be flagged insufficient rather than presented as trustworthy.
    const small = await reportFor("triage-v3");
    expect(small.replay.total).toBeLessThan(10);
    expect(small.replay.sufficient).toBe(false);
  });

  it("keeps judgment notes in the sidecar and off the persisted node", async () => {
    const r = await reportFor("triage-v3");
    const provenance = r.build.provenance["o3"];
    expect(provenance?.judgment).toEqual({
      explained: false,
      exampleCaseIds: ["case-2019-04", "case-2021-11"],
    });
    const node = r.build.nodes.find((n) => n.id === "o3") as unknown as Record<string, unknown>;
    expect("judgment" in node).toBe(false);
  });
});
