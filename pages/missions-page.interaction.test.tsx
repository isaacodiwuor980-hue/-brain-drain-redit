// @vitest-environment happy-dom
import { act, createContext, useContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mission } from "@/lib/types";

const state = vi.hoisted(() => ({
  missions: [] as Mission[],
  milestones: [] as import("@/lib/types").Milestone[],
  brains: [] as import("@/lib/types").Brain[],
  habits: [] as import("@/lib/types").Habit[],
  isLoading: false,
  markCompletedToday: vi.fn(async (): Promise<void> => undefined),
  createMission: vi.fn(async (): Promise<void> => undefined),
  updateMission: vi.fn(async (): Promise<void> => undefined),
  completeMission: vi.fn(async (): Promise<void> => undefined),
  deleteMission: vi.fn(async (): Promise<void> => undefined),
  toggleMilestone: vi.fn(async (): Promise<void> => undefined),
  updateMilestone: vi.fn(async (): Promise<void> => undefined),
  resetDailyMissions: vi.fn(async (): Promise<void> => undefined),
  refresh: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("framer-motion", async () => {
  const React = await import("react");
  const Div = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>>(
    ({ initial: _i, animate: _a, exit: _e, transition: _t, variants: _v, drag: _d, dragConstraints: _dc, dragElastic: _de, onDragEnd: _ode, whileDrag: _wd, ...props }, ref) => <div ref={ref} {...props} />,
  );
  return { motion: { div: Div }, AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</> };
});
vi.mock("wouter", () => ({ useLocation: () => ["/missions", vi.fn()] }));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "owner-1" } }),
}));
vi.mock("@/lib/user-data", () => ({ loadPersonalityTest: async () => null }));
vi.mock("@/lib/device", () => ({ triggerHaptic: () => undefined }));
vi.mock("@/hooks/use-database", () => ({ useDatabase: () => ({ brains: state.brains }) }));
vi.mock("@/hooks/use-habits", () => ({
  useHabits: () => ({ habits: state.habits, markCompletedToday: state.markCompletedToday }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock("@/hooks/use-missions", () => ({
  useMissions: () => ({
    missions: state.missions,
    milestones: state.milestones,
    isLoading: state.isLoading,
    createMission: state.createMission,
    updateMission: state.updateMission,
    completeMission: state.completeMission,
    deleteMission: state.deleteMission,
    toggleMilestone: state.toggleMilestone,
    updateMilestone: state.updateMilestone,
    resetDailyMissions: state.resetDailyMissions,
    refresh: state.refresh,
  }),
}));

vi.mock("@/components/ui/dialog", () => {
  const DialogCtx = createContext<{ open: boolean; onOpenChange?: (open: boolean) => void }>({
    open: false,
  });
  const Dialog = ({
    open = false,
    onOpenChange,
    children,
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    children?: ReactNode;
  }) => <DialogCtx.Provider value={{ open, onOpenChange }}>{children}</DialogCtx.Provider>;
  const DialogTrigger = ({ children }: { children?: ReactNode }) => {
    const { onOpenChange } = useContext(DialogCtx);
    return <span onClick={() => onOpenChange?.(true)}>{children}</span>;
  };
  const DialogContent = ({ children }: { children?: ReactNode }) => {
    const { open, onOpenChange } = useContext(DialogCtx);
    return open ? (
      <div role="dialog">
        <button type="button" onClick={() => onOpenChange?.(false)}>
          Close dialog
        </button>
        {children}
      </div>
    ) : null;
  };
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Dialog, DialogContent, DialogHeader: Pass, DialogTitle: Pass, DialogFooter: Pass, DialogTrigger };
});

import { MissionsPage } from "./MissionsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find((btn) =>
    (btn.textContent ?? "").includes(text),
  );
  if (!match) throw new Error(`Missing button containing "${text}"`);
  return match;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.missions = [
    {
      id: "m-1",
      localOwnerId: "owner-1",
      title: "Existing Mission",
      description: "Existing Description",
      category: "Learning",
      status: "active",
      progress: 0,
      xpReward: 0,
      createdAt: 1_700_000_000_000,
      targetDate: new Date(2026, 11, 25, 12, 0, 0, 0).getTime(),
    },
  ];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(<MissionsPage />);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("MissionsPage interactions", () => {
  it("does not leak canceled edit fields into New Pathway", async () => {
    const missionCard = Array.from(container.querySelectorAll("*")).find(
      (el) => el.tagName === "H3" && el.textContent === "Existing Mission",
    );
    expect(missionCard).toBeTruthy();
    act(() => {
      missionCard!.closest('[class*="cursor-pointer"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const editBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Edit mission"]')!;
    expect(editBtn).toBeTruthy();
    act(() => {
      editBtn.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    act(() => {
      buttonByText("Close dialog").click();
    });
    act(() => {
      buttonByText("New Pathway").click();
    });

    const dialog = container.querySelector('[role="dialog"]')!;
    const titleInput = dialog.querySelector<HTMLInputElement>('input[placeholder="e.g. Master React"]')!;
    const descInput = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    const dateInput = dialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(titleInput.value).toBe("");
    expect(descInput.value).toBe("");
    expect(dateInput.value).toBe("");
  });

  it("prevents double-submit on Create Mission and clears targetDate in Edit", async () => {
    let resolveCreate!: () => void;
    state.createMission.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveCreate = resolve; }),
    );
    act(() => {
      buttonByText("New Pathway").click();
    });
    const dialog = container.querySelector('[role="dialog"]')!;
    setInputValue(dialog.querySelector<HTMLInputElement>('input[placeholder="e.g. Master React"]')!, "Fresh Goal");
    setInputValue(dialog.querySelector<HTMLInputElement>('input[type="date"]')!, "2026-12-25");

    const createBtn = buttonByText("Create Mission");
    act(() => {
      createBtn.click();
      createBtn.click();
    });
    expect(state.createMission).toHaveBeenCalledTimes(1);
    const payload = (state.createMission.mock.calls[0] as unknown as [{ targetDate?: number }])[0];
    expect(new Date(payload.targetDate!).getFullYear()).toBe(2026);
    expect(new Date(payload.targetDate!).getMonth()).toBe(11);
    expect(new Date(payload.targetDate!).getDate()).toBe(25);

    await act(async () => {
      resolveCreate();
      await Promise.resolve();
    });

    const missionCard = Array.from(container.querySelectorAll("h3")).find(
      (el) => el.textContent === "Existing Mission",
    )!;
    act(() => {
      missionCard.closest('[class*="cursor-pointer"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Edit mission"]')!.click();
    });
    const editDialog = container.querySelector('[role="dialog"]')!;
    const editDateInput = editDialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(editDateInput.value).toBe("2026-12-25");
    setInputValue(editDateInput, "");
    await act(async () => {
      buttonByText("Save Changes").click();
      await Promise.resolve();
    });
    expect(state.updateMission).toHaveBeenCalledWith(
      "m-1",
      expect.objectContaining({ targetDate: undefined }),
    );
  });

  it("renders cleanly without infinite re-renders while loading with fresh milestone arrays", () => {
    state.isLoading = true;
    state.missions = [];
    state.milestones = [];
    act(() => {
      root.render(<MissionsPage />);
    });
    expect(container.textContent).toContain("Loading missions...");
  });
});
