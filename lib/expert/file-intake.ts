/**
 * Expert Interview Phase 5: Bounded file-intake parser for transcripts and notes.
 *
 * Accepts plain-text/Markdown/JSON transcript exports up to 256 KiB and parses
 * them through the same line parser used by manual pasted transcripts.
 */
import { parseTranscript, type TranscriptParseError } from "./transcript-parse";
import type { TranscriptSnippet } from "./draft-session";

export const MAX_INTAKE_BYTES = 256 * 1024;
export const MAX_INTAKE_LINES = 500;
const ALLOWED_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".json"]);

export interface FileIntakeResult {
  ok: boolean;
  snippets: TranscriptSnippet[];
  errors: TranscriptParseError[];
  rejectedReason?: string;
}

function fileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot).toLowerCase() : "";
}

export function ingestExpertTranscriptFile(input: {
  filename: string;
  byteLength: number;
  content: string;
}): FileIntakeResult {
  const ext = fileExtension(input.filename.trim());
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, snippets: [], errors: [], rejectedReason: "Unsupported file extension" };
  }
  if (!Number.isFinite(input.byteLength) || input.byteLength <= 0 || input.byteLength > MAX_INTAKE_BYTES) {
    return { ok: false, snippets: [], errors: [], rejectedReason: "File size exceeds 256 KiB safety limit" };
  }

  let text = input.content.replace(/^\uFEFF/, "");
  if (ext === ".json") {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) {
        return { ok: false, snippets: [], errors: [], rejectedReason: "JSON intake must be an array of transcript lines" };
      }
      text = parsed
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "text" in item) {
            const rec = item as { speaker?: unknown; text?: unknown };
            const rawSpeaker = typeof rec.speaker === "string" && rec.speaker.trim() ? rec.speaker.trim().toLowerCase() : "expert";
            return `[${rawSpeaker}] ${String(rec.text ?? "")}`;
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
    } catch {
      return { ok: false, snippets: [], errors: [], rejectedReason: "Invalid JSON transcript file" };
    }
  }

  const lines = text.split(/\r?\n/);
  if (lines.length > MAX_INTAKE_LINES) {
    return { ok: false, snippets: [], errors: [], rejectedReason: "Transcript exceeds 500-line limit" };
  }

  const parsed = parseTranscript(text);
  return {
    ok: parsed.snippets.length > 0 && parsed.errors.length === 0,
    snippets: parsed.snippets,
    errors: parsed.errors,
  };
}
