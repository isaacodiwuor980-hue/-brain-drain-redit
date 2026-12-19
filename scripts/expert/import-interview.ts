/**
 * Transcript lint for real recorded interviews (recording kit §4).
 *
 * Parses a transcript file in the [expert]/[interviewer]/[source] format and
 * prints a per-speaker summary plus every parse error with its line number.
 * Exits non-zero if the transcript has errors — a transcript that lints
 * clean is safe to paste into the interview sidebar.
 *
 * Usage: npx tsx scripts/expert/import-interview.ts <transcript.txt>
 */
import { readFileSync } from "node:fs";
import { parseTranscript, summarizeTranscript } from "../../lib/expert/transcript-parse";

function main(): void {
  const path = process.argv[2];
  if (!path) {
    console.error("Usage: npx tsx scripts/expert/import-interview.ts <transcript.txt>");
    process.exitCode = 1;
    return;
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    console.error(`Could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }

  const { snippets, errors, caseId } = parseTranscript(raw);
  const summary = summarizeTranscript(snippets);

  console.log(`Transcript: ${path}`);
  if (caseId) console.log(`Case reference: ${caseId}`);
  console.log(
    `Utterances: ${summary.total} (expert ${summary.bySpeaker.expert}, interviewer ${summary.bySpeaker.interviewer}, source ${summary.bySpeaker.source}; ${summary.withSourceRefs} with source refs)`,
  );

  if (errors.length === 0) {
    console.log("OK — no parse errors. Safe to import into the interview sidebar.");
    if (summary.bySpeaker.expert === 0) {
      console.error("WARNING: no [expert] lines — nothing can be proposed from this transcript.");
      process.exitCode = 1;
    }
    return;
  }
  console.error(`${errors.length} problem(s):`);
  for (const e of errors) {
    console.error(`  line ${e.line}: ${e.reason}`);
  }
  console.error("Fix these lines before importing — the parser refuses to guess.");
  process.exitCode = 1;
}

main();
