import { describe, expect, it } from "vitest";

import {
  PRACTICE_LIMITS,
  emptyPracticeDraft,
  firstPracticeError,
  isEditablePracticeChallenge,
  toPracticeChallenge,
  toPracticeDraft,
  validatePracticeDraft,
  type PracticeQuestionDraft,
} from "./practice-scenario";

const question = (over: Partial<PracticeQuestionDraft> = {}): PracticeQuestionDraft => ({
  prompt: "Which reading is the blocker?",
  options: [
    { label: "Platelets below 50", explanation: "Below the transfusion threshold." },
    { label: "Normal CRP", explanation: "" },
  ],
  correctIndex: 0,
  ...over,
});

describe("practice scenario drafts", () => {
  it("starts as one empty question and accepts a complete one", () => {
    const draft = emptyPracticeDraft();
    expect(draft).toHaveLength(1);
    expect(validatePracticeDraft("", draft).ok).toBe(false);

    const result = validatePracticeDraft("Sepsis triage", [question()]);
    expect(result.errors).toEqual({});
    expect(result.ok).toBe(true);
  });

  it("names the exact field that is missing", () => {
    const { errors } = validatePracticeDraft("Triage", [
      question({ prompt: "  " }),
      question({
        options: [
          { label: "", explanation: "" },
          { label: "Only one answer", explanation: "" },
        ],
      }),
    ]);
    expect(errors["q0.prompt"]).toBe("Add the question text.");
    expect(errors["q1.optionA"]).toBe("Add answer A.");
    expect(errors["q1.optionB"]).toBeUndefined();
    expect(firstPracticeError(errors)).toBe("Add the question text.");
  });

  it("rejects an empty set and caps the number of questions", () => {
    expect(validatePracticeDraft("Triage", []).errors.questions).toBe("Add at least one question.");

    const tooMany = Array.from({ length: PRACTICE_LIMITS.maxQuestions + 1 }, () => question());
    expect(validatePracticeDraft("Triage", tooMany).errors.questions).toContain(
      String(PRACTICE_LIMITS.maxQuestions),
    );
  });

  it("enforces the length limits the form advertises", () => {
    const longOption = "x".repeat(PRACTICE_LIMITS.option + 1);
    const { errors } = validatePracticeDraft("T".repeat(PRACTICE_LIMITS.title + 1), [
      question({
        options: [
          { label: longOption, explanation: "" },
          { label: "Short", explanation: "y".repeat(PRACTICE_LIMITS.explanation + 1) },
        ],
      }),
    ]);
    expect(errors.title).toContain(String(PRACTICE_LIMITS.title));
    expect(errors["q0.optionA"]).toContain(String(PRACTICE_LIMITS.option));
    expect(errors["q0.explanationB"]).toContain(String(PRACTICE_LIMITS.explanation));
  });

  it("converts a multi-question draft into the stored shape", () => {
    const challenge = toPracticeChallenge(
      "  Sepsis triage  ",
      [
        question(),
        question({
          prompt: "What is the next step?",
          options: [
            { label: "Reassess in 1 hour", explanation: "" },
            { label: "Give antibiotics now", explanation: "Time-critical." },
          ],
          correctIndex: 1,
        }),
      ],
      { id: "challenge-1", now: 1_700_000_000_000 },
    );

    expect(challenge.id).toBe("challenge-1");
    expect(challenge.title).toBe("Sepsis triage");
    expect(challenge.rewardXp).toBe(0);
    expect(challenge.scenarios).toHaveLength(2);
    expect(challenge.scenarios[0].options.map((o) => o.isCorrect)).toEqual([true, false]);
    expect(challenge.scenarios[1].options.map((o) => o.isCorrect)).toEqual([false, true]);
    expect(challenge.scenarios[0].options[0].explanation).toBe("Below the transfusion threshold.");
    expect(challenge.scenarios[0].prompt).toBe("Which reading is the blocker?");
    // Every question keeps exactly two answers, which the store requires.
    expect(challenge.scenarios.every((s) => s.options.length === 2)).toBe(true);
  });

  it("refuses to build from an invalid draft", () => {
    expect(() =>
      toPracticeChallenge("Triage", [question({ prompt: "" })], { id: "c", now: 1 }),
    ).toThrow(/question text/i);
  });

  it("round-trips editable practice challenges and rejects seeded or multi-option scenarios", () => {
    const saved = toPracticeChallenge(
      "Bayesian update",
      [
        question({
          prompt: "What shifts a strong prior?",
          options: [
            { label: "Noise", explanation: "Single sample variance" },
            { label: "High likelihood ratio evidence", explanation: "Updates posterior odds" },
          ],
          correctIndex: 1,
        }),
      ],
      { id: "practice-1", now: 1_700_000_000_000 },
    );

    expect(isEditablePracticeChallenge(saved)).toBe(true);
    expect(toPracticeDraft(saved)).toEqual({
      title: "Bayesian update",
      questions: [
        {
          prompt: "What shifts a strong prior?",
          options: [
            { label: "Noise", explanation: "Single sample variance" },
            { label: "High likelihood ratio evidence", explanation: "Updates posterior odds" },
          ],
          correctIndex: 1,
        },
      ],
    });

    const seeded = { ...saved, category: "Architecture" };
    expect(isEditablePracticeChallenge(seeded)).toBe(false);
    expect(() => toPracticeDraft(seeded)).toThrow(/two-answer practice scenarios/i);
  });
});
