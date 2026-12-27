/**
 * Plain-text interview transcript format + parser (pure, no I/O).
 *
 * This is the import format for REAL recorded interviews (recording kit:
 * docs/EXPERT_INTERVIEW_RECORDING_KIT.md). One utterance per line:
 *
 *   [expert] If the patient is not breathing, start the emergency protocol.
 *   [interviewer] What do you check first?
 *   [source triage-protocol.pdf p12] Breathing but unresponsive requires escalation.
 *
 * Rules:
 *  - The bracketed speaker tag is REQUIRED and must be expert, interviewer,
 *    or source (case-insensitive). Unknown tags are a parse error, not a
 *    guess — mislabelled speech would poison the evidence rule.
 *  - [source <file> pN] attaches a sourceRef (page optional, p may be omitted
 *    for URLs: [source https://example.gov/protocol]).
 *  - Lines starting with # are comments; blank lines are ignored; a single
 *    "## case: <id>" heading records the case id a transcript was told about.
 *  - Snippet ids are stable: t1..tn in line order (so evidence citations in
 *    saved brains stay reproducible for the same transcript).
 */
import type { Speaker, TranscriptSnippet } from "./draft-session";

export interface ParsedLine {
  line: number;
  snippet: TranscriptSnippet;
}

export interface TranscriptParseError {
  line: number;
  reason: "unknown_speaker" | "empty_text" | "too_long" | "bad_source_ref" | "duplicate_id";
}

export interface ParseResult {
  snippets: TranscriptSnippet[];
  errors: TranscriptParseError[];
  /** Case id from a "## case: <id>" heading, if present. */
  caseId: string | null;
}

const SPEAKERS: Record<string, Speaker> = {
  expert: "expert",
  interviewer: "interviewer",
  source: "source",
};

/** Speaker tag + optional source label/page: "[source file.pdf p12] text".
 *  The label may be empty ([source  ]) so it is reported as bad_source_ref
 *  rather than misclassified as an unknown speaker; a bare "[source]" with no
 *  space is a plain source line without a document reference. */
const SOURCE_TAG = /^\[source\s+([^\]]*?)(?:\s+p(\d+))?\]\s*/i;
const PLAIN_TAG = /^\[(expert|interviewer|source)\]\s*/i;

export function parseTranscript(rawInput: string): ParseResult {
  const snippets: TranscriptSnippet[] = [];
  const errors: TranscriptParseError[] = [];
  let caseId: string | null = null;
  const seenIds = new Set<string>();

  // Editors and exports prepend a byte-order mark; it must not turn the
  // first speaker tag into a parse error.
  const raw = rawInput.replace(/^\uFEFF/, "");
  const lines = raw.split(/\r?\n/);
  let index = 0;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const lineNo = i + 1;
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      const heading = trimmed.match(/^##\s*case:\s*(.+)$/i);
      if (heading) caseId = heading[1].trim();
      continue;
    }
    index += 1;
    const id = `t${index}`;

    const sourceMatch = rawLine.match(SOURCE_TAG);
    const plainMatch = sourceMatch ? null : rawLine.match(PLAIN_TAG);
    if (!sourceMatch && !plainMatch) {
      errors.push({ line: lineNo, reason: "unknown_speaker" });
      index -= 1;
      continue;
    }
    const speakerTag = sourceMatch ? "source" : plainMatch![1].toLowerCase();
    const speaker = SPEAKERS[speakerTag];
    const rest = (sourceMatch ? rawLine.slice(sourceMatch[0].length) : rawLine.slice(plainMatch![0].length)).trim();
    if (rest.length === 0) {
      errors.push({ line: lineNo, reason: "empty_text" });
      index -= 1;
      continue;
    }
    if (rest.length > 4000) {
      errors.push({ line: lineNo, reason: "too_long" });
      index -= 1;
      continue;
    }

    const snippet: TranscriptSnippet = { id, speaker, text: rest };
    if (sourceMatch) {
      const label = sourceMatch[1].trim();
      if (label.length === 0) {
        errors.push({ line: lineNo, reason: "bad_source_ref" });
        index -= 1;
        continue;
      }
      snippet.sourceRef = {
        kind: /^https?:\/\//i.test(label) ? "url" : "file",
        id: label,
        ...(sourceMatch[2] ? { page: Number(sourceMatch[2]) } : {}),
      };
    }
    if (seenIds.has(id)) {
      errors.push({ line: lineNo, reason: "duplicate_id" });
      continue;
    }
    seenIds.add(id);
    snippets.push(snippet);
  }

  return { snippets, errors, caseId };
}

/**
 * Human-readable lint of a transcript for the import CLI and the sidebar.
 * Reports what each speaker contributed so the expert can spot a mislabelled
 * recording before it becomes "evidence".
 */
export function summarizeTranscript(snippets: TranscriptSnippet[]): {
  total: number;
  bySpeaker: Record<Speaker, number>;
  withSourceRefs: number;
} {
  const bySpeaker: Record<Speaker, number> = { expert: 0, interviewer: 0, source: 0 };
  let withSourceRefs = 0;
  for (const s of snippets) {
    bySpeaker[s.speaker] += 1;
    if (s.sourceRef) withSourceRefs += 1;
  }
  return { total: snippets.length, bySpeaker, withSourceRefs };
}
