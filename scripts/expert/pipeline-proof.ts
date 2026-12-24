/**
 * Phase-2 offline pipeline proof runner (plan §5 phase 2).
 *
 * Feeds the recorded sample interviews in lib/expert/sample-interviews.ts
 * through the draft session using the model-free stub interviewer and prints
 * one row per interview. Exits non-zero if any invariant fails.
 *
 * Usage: npx tsx scripts/expert/pipeline-proof.ts
 */
import { runPipelineProof } from "../../lib/expert/pipeline-proof";
import { SAMPLE_INTERVIEWS } from "../../lib/expert/sample-interviews";

async function main(): Promise<void> {
  const rows: string[] = [];
  let failures = 0;

  for (const interview of SAMPLE_INTERVIEWS) {
    try {
      const r = await runPipelineProof(interview);
      const ok = Object.values(r.checks).every(Boolean);
      if (!ok) failures++;
      const agreement =
        r.replay.agreement === null ? "n/a" : `${Math.round(r.replay.agreement * 100)}%`;
      rows.push(
        [
          ok ? "PASS" : "FAIL",
          r.interviewId.padEnd(16),
          `snippets=${r.snippetCount}`,
          `ai=${r.proposalsAccepted}`,
          `expert=${r.expertAuthored + r.expertEdited}`,
          `cases=${r.replay.total}`,
          `agree=${agreement}${r.replay.sufficient ? "" : " (small sample)"}`,
          `gaps_asked=${r.gapAskCodes.length}`,
        ].join("  "),
      );
    } catch (err) {
      failures++;
      rows.push(`FAIL  ${interview.id.padEnd(16)}  ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(rows.join("\n"));
  const summary = `${SAMPLE_INTERVIEWS.length - failures}/${SAMPLE_INTERVIEWS.length} interviews passed all pipeline invariants`;
  if (failures > 0) {
    console.error(summary);
    process.exitCode = 1;
  } else {
    console.log(summary);
  }
}

void main();
