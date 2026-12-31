/**
 * Expert Interview Phase 4: Consent-gated server-side interviewer adapter.
 *
 * Keys and model prompts must never leave the server runtime. When explicit
 * user consent has not been granted — or when the remote model times out or
 * returns an invalid turn — this adapter cleanly degrades to the deterministic
 * model-free stubInterviewer without exposing PII or errors.
 */
import { stubInterviewer, type InterviewerInput, type InterviewerPort, type InterviewerTurn } from "./interviewer-port";

export interface ServerModelTransport {
  readonly modelId: string;
  completeTurn(payload: {
    transcript: Array<{ speaker: string; text: string }>;
    gaps: Array<{ level: string; question: string }>;
    signal: AbortSignal;
  }): Promise<InterviewerTurn>;
}

export interface ServerInterviewerOptions {
  consentGranted: boolean | (() => boolean);
  timeoutMs?: number;
  transport: ServerModelTransport;
  fallback?: InterviewerPort;
}

const REDACT_EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const REDACT_PHONE = /(?:^|(?<=\s))(?:\+?\d[\d\s-]{6,}\d)\b/g;

export function redactTranscriptForServer(text: string): string {
  return text.replace(REDACT_EMAIL, "[redacted-email]").replace(REDACT_PHONE, "[redacted-phone]");
}

export function createConsentGatedServerInterviewer(options: ServerInterviewerOptions): InterviewerPort {
  const fallback = options.fallback ?? stubInterviewer;
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 8_000, 250), 30_000);

  return {
    id: options.consentGranted ? `server:${options.transport.modelId}` : fallback.id,
    async nextTurn(input: InterviewerInput): Promise<InterviewerTurn> {
      let consentGranted = false;
      try {
        consentGranted = typeof options.consentGranted === "function"
          ? options.consentGranted()
          : options.consentGranted;
      } catch {
        consentGranted = false;
      }
      if (consentGranted !== true) return fallback.nextTurn(input);

      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Interviewer transport timed out"));
          }, timeoutMs);
        });
        const turn = await Promise.race([options.transport.completeTurn({
          transcript: input.transcript.slice(-24).map((snippet) => ({
            speaker: snippet.speaker,
            text: redactTranscriptForServer(snippet.text),
          })),
          gaps: input.gaps.map((gap) => ({
            level: gap.level,
            question: gap.question,
          })),
          signal: controller.signal,
        }), timeout]);
        if (turn.kind === "done") return turn;
        if (turn.kind === "ask" && typeof turn.question === "string" && turn.question.trim().length >= 5) {
          return { kind: "ask", question: turn.question.trim().slice(0, 400) };
        }
        return fallback.nextTurn(input);
      } catch {
        return fallback.nextTurn(input);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}
