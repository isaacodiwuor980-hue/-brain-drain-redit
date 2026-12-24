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
        errors[`q${index}.option${letter}`] = `Keep answer ${letter} under ${PRACTICE_LIMITS.option} characters.`;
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
 * Convert a saved user-created `DailyChallenge` back into editable draft state.
 */
export function toPracticeDraft(challenge: DailyChallenge): {
  title: string;
  questions: PracticeQuestionDraft[];
} {
  if (!isEditablePracticeChallenge(challenge)) {
    throw new Error("Only two-answer practice scenarios can be edited here.");
  }

  return {
    title: challenge.title,
    questions: challenge.scenarios.map((scenario) => {
      const [first, second] = scenario.options;
      return {
        prompt: scenario.prompt,
        options: [
          { label: first.label, explanation: first.explanation },
          { label: second.label, explanation: second.explanation },
        ],
        correctIndex: second.isCorrect ? 1 : 0,
      };
    }),
  };
}
