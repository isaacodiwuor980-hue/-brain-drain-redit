// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The practice-scenario editor lets an author write several questions in one
 * scenario, each with two answers and an optional explanation. This drives the
 * real form: add a question, fill both, submit, and check what reaches
 * `createChallenge`. Nothing here is shared or scored, which the copy states.
 */

const mock = vi.hoisted(() => ({
  createChallenge: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  updateChallenge: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  deleteChallenge: vi.fn<(...args: unknown[]) => Promise<string>>(async () => "scenario-1"),
  toast: vi.fn(),
  challenges: [] as Record<string, unknown>[],
}));

vi.mock("@/hooks/use-daily-challenges", () => ({
  useDailyChallenges: () => ({
    challenges: mock.challenges,
    attempts: [],
    isLoading: false,
    submitAttempt: vi.fn(),
    isSubmitting: false,
    createChallenge: mock.createChallenge,
    updateChallenge: mock.updateChallenge,
    deleteChallenge: mock.deleteChallenge,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/lib/device", () => ({ triggerHaptic: () => {} }));

import { DailyChallengesSection } from "./DailyChallengesSection";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<DailyChallengesSection />);
  });
}

const byLabel = (label: string) =>
  container.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | null;

async function type(label: string, value: string) {
  const input = byLabel(label);
  expect(input, `input "${label}"`).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input!, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(text: string, tag = "button") {
  const target = Array.from(container.querySelectorAll(tag)).find((el) =>
    (el.textContent ?? "").trim().startsWith(text),
  ) as HTMLElement | undefined;
  expect(target, `${tag} "${text}"`).toBeTruthy();
  await act(async () => {
    target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.challenges = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("practice scenario editor", () => {
  it("starts with one question and can add a second", async () => {
    await render();
    await click("Create a scenario");

    expect(byLabel("Question 1")).toBeTruthy();
    expect(byLabel("Question 2")).toBeNull();

    await click("Add another question");
    expect(byLabel("Question 2")).toBeTruthy();
  });

  it("saves every question with its explanations and correct answers", async () => {
    await render();
    await click("Create a scenario");

    await type("Scenario title", "  Sepsis triage  ");
    await type("Question 1", "Which reading is the blocker?");
    await type("Answer A for question 1", "Platelets below 50");
    await type("Explanation for answer A of question 1", "Below the transfusion threshold");
    await type("Answer B for question 1", "Normal CRP");

    await click("Add another question");
    await type("Question 2", "What is the next step?");
    await type("Answer A for question 2", "Reassess in an hour");
    await type("Answer B for question 2", "Give antibiotics now");
    // Mark answer B correct on the second question.
    const radio = byLabel("Answer B is correct for question 2") as HTMLInputElement;
    await act(async () => {
      radio.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await click("Save scenario");

    expect(mock.createChallenge).toHaveBeenCalledTimes(1);
    const challenge = mock.createChallenge.mock.calls[0][0] as {
      title: string;
      rewardXp: number;
      scenarios: {
        prompt: string;
        options: { label: string; explanation: string; isCorrect: boolean }[];
      }[];
    };
    expect(challenge.title).toBe("Sepsis triage");
    expect(challenge.rewardXp).toBe(0);
    expect(challenge.scenarios).toHaveLength(2);
    expect(challenge.scenarios[0].options[0]).toEqual({
      id: "a",
      label: "Platelets below 50",
      explanation: "Below the transfusion threshold",
      isCorrect: true,
    });
    expect(challenge.scenarios[1].options.map((o) => o.isCorrect)).toEqual([false, true]);
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Scenario saved on this device" }),
    );
  });

  it("refuses to save an incomplete scenario and says which field is wrong", async () => {
    await render();
    await click("Create a scenario");
    await type("Scenario title", "Untitled practice");

    await click("Save scenario");

    expect(mock.createChallenge).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Add the question text.");
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Scenario needs a fix", variant: "destructive" }),
    );
  });

  it("reopens a saved scenario for editing and saves back to the same scenario", async () => {
    mock.challenges = [
      {
        id: "scenario-1",
        localOwnerId: "alice",
        origin: "user",
        dateString: "2026-01-05",
        title: "Sepsis triage",
        description: "User-created practice scenario",
        category: "Practice",
        difficulty: "beginner",
        type: "diagnostic_tree",
        rewardXp: 0,
        createdAt: 1,
        scenarios: [
          {
            id: "s1",
            prompt: "Which reading is the blocker?",
            options: [
              { id: "a", label: "Platelets below 50", explanation: "Threshold", isCorrect: true },
              { id: "b", label: "Normal CRP", explanation: "", isCorrect: false },
            ],
          },
        ],
      },
    ];
    await render();

    await click("Edit", "button[aria-label]");

    // The form opens prefilled from the saved scenario.
    expect(byLabel("Scenario title")?.value).toBe("Sepsis triage");
    expect(byLabel("Question 1")?.value).toBe("Which reading is the blocker?");
    expect(byLabel("Answer A for question 1")?.value).toBe("Platelets below 50");

    await type("Scenario title", "Sepsis triage, revised");
    await click("Save changes");

    expect(mock.createChallenge).not.toHaveBeenCalled();
    expect(mock.updateChallenge).toHaveBeenCalledTimes(1);
    const [id, challenge] = mock.updateChallenge.mock.calls[0] as [
      string,
      { title: string; id: string },
    ];
    expect(id).toBe("scenario-1");
    expect(challenge.title).toBe("Sepsis triage, revised");
    expect(challenge.id).toBe("scenario-1");
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Scenario updated on this device" }),
    );
  });

  it("refuses to open a scenario the editor cannot represent, with an honest reason", async () => {
    mock.challenges = [
      {
        id: "scenario-wide",
        localOwnerId: "alice",
        origin: "user",
        dateString: "2026-01-05",
        title: "Four-way triage",
        description: "User-created practice scenario",
        category: "Practice",
        difficulty: "beginner",
        type: "diagnostic_tree",
        rewardXp: 0,
        createdAt: 1,
        scenarios: [
          {
            id: "s1",
            prompt: "Pick one",
            options: [
              { id: "a", label: "One", explanation: "", isCorrect: true },
              { id: "b", label: "Two", explanation: "", isCorrect: false },
              { id: "c", label: "Three", explanation: "", isCorrect: false },
            ],
          },
        ],
      },
    ];
    await render();

    await click("Edit", "button[aria-label]");

    expect(byLabel("Scenario title")).toBeNull();
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "This scenario can't be edited here",
        variant: "destructive",
      }),
    );
  });

  it("deletes a saved scenario only after an explicit confirmation", async () => {
    mock.challenges = [
      {
        id: "scenario-1",
        localOwnerId: "alice",
        origin: "user",
        dateString: "2026-01-05",
        title: "Sepsis triage",
        description: "User-created practice scenario",
        category: "Practice",
        difficulty: "beginner",
        type: "diagnostic_tree",
        rewardXp: 0,
        createdAt: 1,
        scenarios: [
          {
            id: "s1",
            prompt: "Which reading is the blocker?",
            options: [
              { id: "a", label: "Platelets below 50", explanation: "", isCorrect: true },
              { id: "b", label: "Normal CRP", explanation: "", isCorrect: false },
            ],
          },
        ],
      },
    ];
    await render();

    // happy-dom has no window.confirm, so the confirmation is supplied here.
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);

    await click("Delete", "button[aria-label]");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mock.deleteChallenge).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await click("Delete", "button[aria-label]");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mock.deleteChallenge).toHaveBeenCalledWith("scenario-1");
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Scenario deleted from this device" }),
    );
    vi.unstubAllGlobals();
  });

  it("cannot remove the only question", async () => {
    await render();
    await click("Create a scenario");

    const remove = Array.from(container.querySelectorAll("button")).find(
      (el) => (el.textContent ?? "").trim() === "Remove question",
    ) as HTMLButtonElement;
    expect(remove).toBeTruthy();
    expect(remove.disabled).toBe(true);
  });
});
