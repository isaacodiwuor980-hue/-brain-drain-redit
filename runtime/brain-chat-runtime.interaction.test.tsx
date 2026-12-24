// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain, Node } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
}));

vi.mock("framer-motion", async () => {
  const React = await import("react");
  const Div = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>>(
    ({ initial: _i, animate: _a, exit: _e, transition: _t, variants: _v, drag: _d, dragConstraints: _dc, dragElastic: _de, onDragEnd: _ode, whileDrag: _wd, ...props }, ref) => <div ref={ref} {...props} />,
  );
  return { motion: { div: Div }, AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</> };
});
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "owner-1" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/device", () => ({ triggerHaptic: vi.fn() }));
vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null), DialogContent: Pass };
});

import { BrainChatRuntime } from "./BrainChatRuntime";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const brain: Brain = {
  id: "brain-chat-1",
  user_id: "owner-1",
  localOwnerId: "owner-1",
  title: "Diagnostic Brain",
  description: "",
  category: "General",
  root_node_id: null,
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_000,
};

const nodes: Node[] = [
  {
    id: "out-1",
    brain_id: "brain-chat-1",
    node_type: "outcome",
    result_text: "Done",
    next_steps: "Ship it",
    if_true_node_id: null,
    if_false_node_id: null,
  },
  {
    id: "q-1",
    brain_id: "brain-chat-1",
    node_type: "question",
    question_text: "Is the branch wired?",
    if_true_node_id: "out-1",
    if_false_node_id: "missing-node",
  },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <BrainChatRuntime brain={brain} initialNodes={nodes} isOpen={true} onClose={vi.fn()} />,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("BrainChatRuntime branch safety and restart", () => {
  it("stays on current question with a toast on dangling branches and restarts to fallback root", () => {
    expect(container.textContent).toContain("Is the branch wired?");

    const noBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "No",
    )!;
    act(() => noBtn.click());

    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Broken branch", variant: "destructive" }),
    );
    expect(container.textContent).toContain("Is the branch wired?");
    expect(container.textContent).not.toContain("Engine Halted");

    const yesBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Yes",
    )!;
    act(() => yesBtn.click());
    expect(container.textContent).toContain("Diagnostic Complete");

    const restartBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Restart brain"]')!;
    act(() => restartBtn.click());
    expect(container.textContent).toContain("Is the branch wired?");
    expect(container.textContent).not.toContain("Engine Halted");
  });
});
