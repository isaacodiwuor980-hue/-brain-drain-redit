import type { DailyChallenge } from "@/lib/extension-types";
import { formatLocalDate } from "@/lib/local-date";

/**
 * Pure builder/validator for the local "create a practice scenario" form.
 *
 * A practice scenario is device-local: it is not shared, not moderated and awards
 * no XP. What it does do is let an author write several questions in one go, each
 * with two answers and an optional explanation per answer, so a saved scenario is
 * a usable practice set rather than a single throwaway question.
 *
 * The limits here mirror what `useDailyChallenges.createChallenge` accepts, and
 * are tighter for typing comfort; `toPracticeChallenge` therefore always produces
 * something the store will accept.
 */

export const PRACTICE_LIMITS = {
  maxQuestions: 10,
  title: 120,
  prompt: 500,
  option: 300,
  explanation: 300,
} as const;

export interface PracticeOptionDraft {
  label: string;
  explanation: string;
}

export interface PracticeQuestionDraft {
  prompt: string;
  options: [PracticeOptionDraft, PracticeOptionDraft];
  /** Index into `options` of the correct answer. */
  correctIndex: 0 | 1;
}

export type PracticeErrors = Record<string, string>;

export function emptyPracticeQuestion(): PracticeQuestionDraft {
  return {
    prompt: "",
    options: [
      { label: "", explanation: "" },
      { label: "", explanation: "" },
    ],
    correctIndex: 0,
  };
}

export function emptyPracticeDraft(): PracticeQuestionDraft[] {
  return [emptyPracticeQuestion()];
}

/**
 * Validate a draft. Errors are keyed by field so the form can attach a message to
 * the exact input; `questions` carries whole-set problems (empty or too many).
 */
export function validatePracticeDraft(
  title: string,
  questions: readonly PracticeQuestionDraft[],
): { ok: boolean; errors: PracticeErrors } {
  const errors: PracticeErrors = {};

  if (!title.trim()) errors.title = "Add a title for this scenario.";
  else if (title.trim().length > PRACTICE_LIMITS.title)
    errors.title = `Keep the title under ${PRACTICE_LIMITS.title} characters.`;

  if (questions.length === 0) errors.questions = "Add at least one question.";
  else if (questions.length > PRACTICE_LIMITS.maxQuestions)
    errors.questions = `A scenario can hold at most ${PRACTICE_LIMITS.maxQuestions} questions.`;

  questions.forEach((question, index) => {
    if (!question.prompt.trim()) {
      errors[`q${index}.prompt`] = "Add the question text.";
    } else if (question.prompt.trim().length > PRACTICE_LIMITS.prompt) {
      errors[`q${index}.prompt`] = `Keep the question under ${PRACTICE_LIMITS.prompt} characters.`;
    }

    (["A", "B"] as const).forEach((letter, optionIndex) => {
      const option = question.options[optionIndex];
      if (!option.label.trim()) {
        errors[`q${index}.option${letter}`] = `Add answer ${letter}.`;
      } else if (option.label.trim().length > PRACTICE_LIMITS.option) {
        errors[`q${index}.option${letter}`] =
          `Keep answer ${letter} under ${PRACTICE_LIMITS.option} characters.`;
      }
      if (option.explanation.trim().length > PRACTICE_LIMITS.explanation) {
        errors[`q${index}.explanation${letter}`] =
          `Keep the explanation under ${PRACTICE_LIMITS.explanation} characters.`;
      }
    });

    if (question.correctIndex !== 0 && question.correctIndex !== 1) {
      errors[`q${index}.correct`] = "Choose which answer is correct.";
    }
  });

  return { ok: Object.keys(errors).length === 0, errors };
}

/** The first error message, for a toast; stable order (title, set, questions). */
export function firstPracticeError(errors: PracticeErrors): string {
  const order = ["title", "questions"];
  for (const key of order) {
    if (errors[key]) return errors[key];
  }
  const remaining = Object.keys(errors);
  return remaining.length > 0 ? errors[remaining[0]] : "";
}

export interface PracticeChallengeMeta {
  id: string;
  now: number;
}

/**
 * Convert a validated draft into the `DailyChallenge` the local store accepts.
 * Throws if the draft is invalid — callers validate first and show field errors.
 */
export function toPracticeChallenge(
  title: string,
  questions: readonly PracticeQuestionDraft[],
  meta: PracticeChallengeMeta,
): DailyChallenge {
  const { ok, errors } = validatePracticeDraft(title, questions);
  if (!ok) {
    throw new Error(firstPracticeError(errors) || "This scenario is incomplete.");
  }

  return {
    id: meta.id,
    origin: "user",
    dateString: formatLocalDate(meta.now),
    title: title.trim(),
    description: "User-created practice scenario",
    category: "Practice",
    difficulty: "beginner",
    type: "diagnostic_tree",
    rewardXp: 0,
    createdAt: meta.now,
    scenarios: questions.map((question) => ({
      id: crypto.randomUUID(),
      prompt: question.prompt.trim(),
      options: question.options.map((option, optionIndex) => ({
        id: optionIndex === 0 ? "a" : "b",
        label: option.label.trim(),
        explanation: option.explanation.trim(),
        isCorrect: question.correctIndex === optionIndex,
      })),
    })),
  };
}

/** Legacy rows written before `origin` existed still carry this description. */
const LEGACY_USER_DESCRIPTION = "User-created practice scenario";

/**
 * True when the challenge was written by the account rather than being a daily
 * seed. Written scenarios are kept across days; seeds are not.
 */
export function isUserPracticeScenario(
  challenge: Pick<DailyChallenge, "origin" | "description">,
): boolean {
  if (challenge.origin === "user") return true;
  if (challenge.origin === "seed") return false;
  return challenge.description === LEGACY_USER_DESCRIPTION;
}

/**
 * Only device-local user-created scenarios matching the two-option draft
 * contract can be edited in the practice editor. Seeded daily challenges
 * remain read-only.
 */
export function isEditablePracticeChallenge(challenge: DailyChallenge): boolean {
  return (
    challenge.category === "Practice" &&
    challenge.scenarios.length >= 1 &&
    challenge.scenarios.length <= PRACTICE_LIMITS.maxQuestions &&
    challenge.scenarios.every(
      (scenario) =>
        scenario.options.length === 2 &&
        scenario.options.filter((option) => option.isCorrect).length === 1,
    )
  );
}

/**
 * The challenges this account should see today: every practice scenario it wrote
 * (whatever day it wrote it, because a scenario is not a daily item) plus today's
 * seeds. Other accounts' rows never appear.
 */
export function selectVisibleChallenges<
  T extends Pick<DailyChallenge, "localOwnerId" | "dateString" | "origin" | "description">,
>(stored: readonly T[], ownerId: string, todayString: string): T[] {
  if (!ownerId) return [];
  return stored.filter((challenge) => {
    if (challenge.localOwnerId !== ownerId) return false;
    if (isUserPracticeScenario(challenge)) return true;
    return challenge.dateString === todayString;
  });
}

/**
 * Rebuild an editable draft from a saved scenario, so the editor can reopen it.
 * Throws — with a message the UI can show — when the scenario cannot be
 * represented as a draft (non-Practice category, more than two answers per
 * question, more than the editor's question limit, or no correct answer).
 */
export function toPracticeDraft(challenge: Pick<DailyChallenge, "title" | "scenarios"> & { category?: string }): {
  title: string;
  questions: PracticeQuestionDraft[];
} {
  if (typeof challenge.category === "string" && challenge.category !== "Practice") {
    throw new Error("Only two-answer practice scenarios can be edited here.");
  }
  const scenarios = challenge.scenarios ?? [];
  if (scenarios.length === 0) throw new Error("This scenario has no questions to edit.");
  if (scenarios.length > PRACTICE_LIMITS.maxQuestions) {
    throw new Error(
      `This scenario has more than ${PRACTICE_LIMITS.maxQuestions} questions; it cannot be edited here.`,
    );
  }

  const questions = scenarios.map((scenario, index) => {
    if (scenario.options.length !== 2) {
      throw new Error(
        `Question ${index + 1} has ${scenario.options.length} answers; this editor supports two.`,
      );
    }
    const correctIndex = scenario.options.findIndex((option) => option.isCorrect);
    if (correctIndex !== 0 && correctIndex !== 1) {
      throw new Error(`Question ${index + 1} has no correct answer recorded.`);
    }
    return {
      prompt: scenario.prompt,
      options: [
        { label: scenario.options[0].label, explanation: scenario.options[0].explanation ?? "" },
        { label: scenario.options[1].label, explanation: scenario.options[1].explanation ?? "" },
      ] as [PracticeOptionDraft, PracticeOptionDraft],
      correctIndex: (correctIndex === 0 ? 0 : 1) as 0 | 1,
    };
  });

  return { title: challenge.title, questions };
}
