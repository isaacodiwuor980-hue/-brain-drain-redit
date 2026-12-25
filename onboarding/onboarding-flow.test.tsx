/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  start: vi.fn(),
  get: vi.fn(),
  advance: vi.fn(),
  personalityGet: vi.fn(),
  expertSubmit: vi.fn(),
  expertSubmitReview: vi.fn(),
  expertMe: vi.fn(),
  toast: vi.fn(),
  setLocation: vi.fn(),
}));

vi.mock("wouter", () => ({ useLocation: () => ["/onboarding", m.setLocation] }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("@/lib/api/community", () => ({
  onboardingApi: { start: m.start, get: m.get, advance: m.advance },
  personalityApi: { get: m.personalityGet },
  expertsApi: {
    submit: m.expertSubmit,
    submitForReview: m.expertSubmitReview,
    me: m.expertMe,
  },
}));

import { OnboardingFlow } from "./OnboardingFlow";

type Step = "profile" | "interests" | "personality" | "experts" | "done";
let state: { revision: number; currentStep: Step; scratch: Record<string, unknown> };
let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  state = { revision: 1, currentStep: "profile", scratch: { displayName: "Ada", bio: "" } };
  m.start.mockResolvedValue(undefined);
  m.get.mockImplementation(async () => ({ ...state, scratch: { ...state.scratch } }));
  m.advance.mockImplementation(async (nextStep: Step, _revision: number, _operationId: string, scratch?: Record<string, unknown>) => {
    state = {
      ...state,
      revision: state.revision + 1,
      currentStep: nextStep,
      scratch: { ...state.scratch, ...scratch },
    };
    return {};
  });
  m.personalityGet.mockResolvedValue(null);
  m.expertSubmit.mockResolvedValue({ id: "expert", status: "draft" });
  m.expertSubmitReview.mockResolvedValue({ id: "expert", status: "pending_review" });
  m.expertMe.mockResolvedValue({ credentialStatus: "pending_review" });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
});

async function renderFlow(onComplete = vi.fn()) {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(<OnboardingFlow onComplete={onComplete} />));
  return { element, onComplete };
}

async function clickButton(text: string) {
  const button = Array.from(element!.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(text),
  );
  expect(button, `button containing ${text}`).toBeDefined();
  await act(async () => button!.click());
}

describe("OnboardingFlow completion", () => {
  it("renders a destination for an already-completed server state", async () => {
    state.currentStep = "done";
    const { element, onComplete } = await renderFlow();
    await vi.waitFor(() => expect(element!.textContent).toContain("Onboarding complete"));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(element!.textContent).not.toContain("Warming up");
    await clickButton("Go to home");
    expect(m.setLocation).toHaveBeenCalledWith("/");
  });

  it("does not reload a completed flow when the completion callback identity changes", async () => {
    state.currentStep = "done";
    const firstComplete = vi.fn();
    const nextComplete = vi.fn();
    await renderFlow(firstComplete);
    await vi.waitFor(() => expect(firstComplete).toHaveBeenCalledTimes(1));

    await act(async () => root!.render(<OnboardingFlow onComplete={nextComplete} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.get).toHaveBeenCalledTimes(1);
    expect(nextComplete).not.toHaveBeenCalled();
  });

  it("completes the final advance and makes Back controls review earlier steps", async () => {
    const { element, onComplete } = await renderFlow();
    await vi.waitFor(() => expect(element!.textContent).toContain("Set up your profile"));
    await clickButton("Next");
    await vi.waitFor(() => expect(element!.textContent).toContain("What are you curious about?"));
    expect(m.advance).toHaveBeenCalledTimes(1);

    // Back is local review, not a server transition.
    await clickButton("Back");
    await vi.waitFor(() => expect(element!.textContent).toContain("Set up your profile"));
    expect(m.advance).toHaveBeenCalledTimes(1);
    await clickButton("Continue");
    await vi.waitFor(() => expect(element!.textContent).toContain("What are you curious about?"));
    expect(m.advance).toHaveBeenCalledTimes(1);

    await clickButton("Skip");
    await vi.waitFor(() => expect(element!.textContent).toContain("Take the personality test"));
    await clickButton("Back");
    await vi.waitFor(() => expect(element!.textContent).toContain("What are you curious about?"));
    await clickButton("Continue");
    await vi.waitFor(() => expect(element!.textContent).toContain("Take the personality test"));
    expect(m.advance).toHaveBeenCalledTimes(2);

    await clickButton("Skip for now");
    await vi.waitFor(() => expect(element!.textContent).toContain("Apply to the expert directory"));
    await clickButton("Back");
    await vi.waitFor(() => expect(element!.textContent).toContain("Take the personality test"));
    await clickButton("Continue");
    await vi.waitFor(() => expect(element!.textContent).toContain("Apply to the expert directory"));
    expect(m.advance).toHaveBeenCalledTimes(3);

    await clickButton("Finish");
    await vi.waitFor(() => expect(element!.textContent).toContain("Onboarding complete"));
    expect(m.advance).toHaveBeenCalledTimes(4);
    expect(onComplete).toHaveBeenCalledTimes(1);
    await clickButton("Go to home");
    expect(m.setLocation).toHaveBeenCalledWith("/");
  });
});
