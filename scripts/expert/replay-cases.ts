/**
 * Replay-case runner for real expert cases (recording kit §6).
 *
 * Runs a saved brain against a batch of real past cases the expert decided
 * themselves and prints the honest agreement report. This is the offline
 * counterpart to the interview sidebar: once a brain is saved (Library →
 * export), this script measures it against reality.
 *
 * Usage:
 *   npx tsx scripts/expert/replay-cases.ts <brain.json> <cases.json>
 *
 * brain.json accepts either a saved BrainData shape ({ "brain": {...},
 * "nodes": [...] }) or a minimal shape ({ "root_node_id": "...", "nodes":
 * [...] }). cases.json is an array of
 *   { "id": "c1", "answers": { "q1": true }, "expectedOutcomeId": "o3" }
 * (answers keyed by question node id, true = YES; expectedOutcomeId = the
 * outcome the expert actually chose for that case).
 *
 * Exit codes: 0 = report produced (agreement is a FINDING, not pass/fail);
 * 1 = usage error, unreadable file, malformed input or invalid case batch.
 */
import { readFileSync } from "node:fs";
import { replayCases, type ReplayCase } from "../../lib/expert/replay-validation";
import type { Brain, Node } from "../../lib/types";

interface ParsedInput {
  brain: Pick<Brain, "root_node_id">;
  nodes: Node[];
  label: string;
}

function parseBrainFile(path: string): ParsedInput {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof data !== "object" || data === null) {
    throw new Error("brain file must contain a JSON object");
  }
  const obj = data as { brain?: Pick<Brain, "root_node_id">; nodes?: unknown; root_node_id?: string | null };
  if (obj.brain && Array.isArray(obj.nodes)) {
    return { brain: obj.brain, nodes: obj.nodes as Node[], label: "brain+nodes" };
  }
  if ("root_node_id" in obj && Array.isArray(obj.nodes)) {
    return { brain: { root_node_id: obj.root_node_id ?? null }, nodes: obj.nodes as Node[], label: "minimal" };
  }
  throw new Error(
    'brain file must be { "brain": {...}, "nodes": [...] } or { "root_node_id": "...", "nodes": [...] }',
  );
}

function parseCasesFile(path: string): ReplayCase[] {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(data)) throw new Error("cases file must contain a JSON array");
  return data as ReplayCase[];
}

function main(): void {
  const [brainPath, casesPath] = process.argv.slice(2);
  if (!brainPath || !casesPath) {
    console.error("Usage: npx tsx scripts/expert/replay-cases.ts <brain.json> <cases.json>");
    process.exitCode = 1;
    return;
  }

  let input: ParsedInput;
  let cases: ReplayCase[];
  try {
    input = parseBrainFile(brainPath);
  } catch (err) {
    console.error(`Brain file invalid: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }
  try {
    cases = parseCasesFile(casesPath);
  } catch (err) {
    console.error(`Cases file invalid: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }

  let report;
  try {
    report = replayCases(input.brain, input.nodes, cases);
  } catch (err) {
    console.error(`Case batch rejected: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }

  console.log(`Replay report (${input.label}, ${input.nodes.length} nodes, root=${input.brain.root_node_id ?? "none"})`);
  console.log("");
  for (const r of report.results) {
    const detail =
      r.status === "match" || r.status === "mismatch"
        ? `reached=${r.reachedOutcomeId} expected=${r.expectedOutcomeId}`
        : `stopped at=${r.stoppedAtNodeId ?? "-"} reason=${r.reason ?? "-"}`;
    console.log(
      `${r.status.toUpperCase().padEnd(10)} ${r.caseId.padEnd(20)} ${detail}`,
    );
  }
  const agreement =
    report.agreement === null ? "n/a" : `${Math.round(report.agreement * 1000) / 10}%`;
  console.log("");
  console.log(
    `total=${report.total}  matches=${report.matches}  mismatches=${report.mismatches}  incomplete=${report.incomplete}  invalid=${report.invalid}`,
  );
  console.log(`agreement=${agreement}  sample=${report.sufficient ? `sufficient (>= ${10})` : "TOO SMALL to rely on (< 10 cases)"}`);
  console.log(report.note);
}

main();
