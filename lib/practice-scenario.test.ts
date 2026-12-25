import { describe, expect, it } from "vitest";

import {
  PRACTICE_LIMITS,
  emptyPracticeDraft,
  firstPracticeError,
  isEditablePracticeChallenge,
  isUserPracticeScenario,
  selectVisibleChallenges,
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

describe("practice scenarios across days", () => {
  const saved = (over: Record<string, unknown> = {}) => ({
    localOwnerId: "alice",
    dateString: "2026-12-10",
    origin: "user" as const,
    description: "User-created practice scenario",
    ...over,
  });

  it("marks a saved scenario as written by the account", () => {
    const challenge = toPracticeChallenge("Sepsis triage", [question()], {
      id: "c1",
      now: Date.now(),
    });
    expect(challenge.origin).toBe("user");
    expect(isUserPracticeScenario(challenge)).toBe(true);
    expect(isUserPracticeScenario({ origin: "seed", description: "Daily" })).toBe(false);
  });

  it("keeps a scenario written on an earlier day, and only today's seeds", () => {
    const rows = [
      saved(),
      saved({ origin: "seed", dateString: "2026-12-01", description: "Old daily drill" }),
      saved({ origin: "seed", dateString: "2026-12-17", description: "Today's drill" }),
      saved({ localOwnerId: "bob" }),
    ];

    const visible = selectVisibleChallenges(rows, "alice", "2026-12-17");
    expect(visible.map((row) => row.dateString)).toEqual(["2026-12-10", "2026-12-17"]);
    expect(visible.every((row) => row.localOwnerId === "alice")).toBe(true);
  });

  it("recognises scenarios saved before the origin field existed", () => {
    const legacy = {
      localOwnerId: "alice",
      dateString: "2026-11-02",
      description: "User-created practice scenario",
    };
    expect(isUserPracticeScenario(legacy)).toBe(true);
    expect(selectVisibleChallenges([legacy], "alice", "2026-12-17")).toHaveLength(1);
  });

  it("shows nothing for an empty or foreign account", () => {
    expect(selectVisibleChallenges([saved()], "", "2026-12-17")).toEqual([]);
    expect(selectVisibleChallenges([saved()], "bob", "2026-12-17")).toEqual([]);
  });
});

describe("editing a saved scenario", () => {
  const roundTrip = () =>
    toPracticeChallenge(
      "Sepsis triage",
      [
        { ...question(), correctIndex: 1 },
        question({
          prompt: "What is the next step?",
          options: [
            { label: "Reassess in an hour", explanation: "Too slow here." },
            { label: "Give antibiotics now", explanation: "Time-critical." },
          ],
        }),
      ],
      { id: "c1", now: Date.UTC(2026, 11, 17, 10) },
    );

  it("rebuilds an editable draft that saves back to the same scenario", () => {
    const draft = toPracticeDraft(roundTrip());
    expect(draft.title).toBe("Sepsis triage");
    expect(draft.questions).toHaveLength(2);
    expect(draft.questions[0].correctIndex).toBe(1);
    expect(draft.questions[0].options[1].explanation).toBe("");

    // Saving the reopened draft produces the same questions, not a degraded copy.
    const again = toPracticeChallenge(draft.title, draft.questions, { id: "c1", now: Date.now() });
    expect(again.scenarios.map((s) => s.prompt)).toEqual(
      roundTrip().scenarios.map((s) => s.prompt),
    );
    expect(again.scenarios.map((s) => s.options.map((o) => o.isCorrect))).toEqual([
      [false, true],
      [true, false],
    ]);
  });

  it("refuses a scenario the editor cannot represent, and says why", () => {
    const threeAnswers = {
      ...roundTrip(),
      scenarios: [
        {
          ...roundTrip().scenarios[0],
          options: [
            { id: "a", label: "One", explanation: "", isCorrect: true },
            { id: "b", label: "Two", explanation: "", isCorrect: false },
            { id: "c", label: "Three", explanation: "", isCorrect: false },
          ],
        },
      ],
    };
    expect(() => toPracticeDraft(threeAnswers)).toThrow(/supports two/u);

    const noCorrect = {
      ...roundTrip(),
      scenarios: [
        {
          ...roundTrip().scenarios[0],
          options: roundTrip().scenarios[0].options.map((o) => ({ ...o, isCorrect: false })),
        },
      ],
    };
    expect(() => toPracticeDraft(noCorrect)).toThrow(/no correct answer/u);

    expect(() => toPracticeDraft({ ...roundTrip(), scenarios: [] })).toThrow(/no questions/u);
  });
});
