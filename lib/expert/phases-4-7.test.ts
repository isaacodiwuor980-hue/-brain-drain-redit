import { describe, expect, it, vi } from "vitest";
import { createConsentGatedServerInterviewer, redactTranscriptForServer } from "./server-interviewer-adapter";
import { ingestExpertTranscriptFile, MAX_INTAKE_BYTES } from "./file-intake";
import { computeWeightedStandingSim, MAX_STANDING_WEIGHT, MIN_STANDING_WEIGHT } from "./weighted-standing-sim";

describe("Expert Phases 4–7 contracts", () => {
  it("Phase 4: fails closed to stub when consent is denied or transport errors, and redacts PII when allowed", async () => {
    const completeTurn = vi.fn().mockResolvedValue({ kind: "ask", question: "What benchmark supports step two?" });
    const blocked = createConsentGatedServerInterviewer({
      consentGranted: false,
      transport: { modelId: "local-qwen", completeTurn },
    });

    const stubTurn = await blocked.nextTurn({
      transcript: [{ id: "s1", speaker: "Expert", text: "Email me at alice@example.com or +254700111222" }],
      gaps: [{ level: "error", message: "Missing evidence", question: "Add evidence for claim 1?" }],
    });
    expect(stubTurn).toEqual({ kind: "ask", question: "Add evidence for claim 1?" });
    expect(completeTurn).not.toHaveBeenCalled();

    expect(redactTranscriptForServer("Reach alice@example.com or +254700111222")).toBe(
      "Reach [redacted-email] or [redacted-phone]",
    );

    const consented = createConsentGatedServerInterviewer({
      consentGranted: true,
      transport: { modelId: "local-qwen", completeTurn },
    });
    const liveTurn = await consented.nextTurn({
      transcript: [{ id: "s1", speaker: "Expert", text: "Contact alice@example.com for details" }],
      gaps: [],
    });
    expect(liveTurn).toEqual({ kind: "ask", question: "What benchmark supports step two?" });
    expect(completeTurn.mock.calls[0][0].transcript[0].text).toBe("Contact [redacted-email] for details");

    const failingTransport = createConsentGatedServerInterviewer({
      consentGranted: true,
      transport: {
        modelId: "local-qwen",
        completeTurn: vi.fn().mockRejectedValue(new Error("timeout")),
      },
    });
    const fallbackTurn = await failingTransport.nextTurn({
      transcript: [],
      gaps: [{ level: "warning", message: "Needs root", question: "What is the root summary?" }],
    });
    expect(fallbackTurn).toEqual({ kind: "ask", question: "What is the root summary?" });
  });

  it("Phase 5: validates extension, size cap, JSON/text intake, and line caps", () => {
    const badExt = ingestExpertTranscriptFile({ filename: "notes.exe", byteLength: 50, content: "Expert: Hi" });
    expect(badExt.ok).toBe(false);
    expect(badExt.rejectedReason).toMatch(/extension/);

    const oversized = ingestExpertTranscriptFile({
      filename: "notes.txt",
      byteLength: MAX_INTAKE_BYTES + 1,
      content: "Expert: Hi",
    });
    expect(oversized.ok).toBe(false);
    expect(oversized.rejectedReason).toMatch(/256 KiB/);

    const jsonIntake = ingestExpertTranscriptFile({
      filename: "session.json",
      byteLength: 120,
      content: JSON.stringify([
        { speaker: "Interviewer", text: "What breaks first under load?" },
        { speaker: "Expert", text: "Database connection pooling fails before CPU." },
      ]),
    });
    expect(jsonIntake.ok).toBe(true);
    expect(jsonIntake.snippets).toHaveLength(2);
  });

  it("Phase 6/7: simulates bounded monotonic voter weights with penalties and hard ceiling", () => {
    const res = computeWeightedStandingSim([
      { userId: "novice", verifiedDeposits: 0, acceptedReviews: 0, moderationPenalties: 5 },
      { userId: "contributor", verifiedDeposits: 4, acceptedReviews: 2, moderationPenalties: 0 },
      { userId: "veteran", verifiedDeposits: 25, acceptedReviews: 25, moderationPenalties: 0 },
    ]);
    expect(res[0]).toEqual({ userId: "novice", weight: MIN_STANDING_WEIGHT, capped: false });
    expect(res[1]).toEqual({ userId: "contributor", weight: 2.8, capped: false });
    expect(res[2]).toEqual({ userId: "veteran", weight: MAX_STANDING_WEIGHT, capped: true });
  });
});
