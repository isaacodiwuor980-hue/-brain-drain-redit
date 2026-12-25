// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Node } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-skills", () => ({ useSkills: () => ({ skills: [] }) }));
vi.mock("@/hooks/use-habits", () => ({
  useHabits: () => ({
    habits: [],
    habitsByTopic: () => [],
    createHabit: vi.fn(),
  }),
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "owner-1" } }),
}));
vi.mock("@/lib/db", () => ({ idb: { get: vi.fn() } }));

import { NodeEditor } from "./NodeEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const [nodes, setNodes] = useState<Node[]>([
    {
      id: "n-root",
      brain_id: "b-1",
      localOwnerId: "owner-1",
      node_type: "question",
      question_text: "Root Question",
      if_true_node_id: "n-target",
      if_false_node_id: "n-target",
    },
    {
      id: "n-target",
      brain_id: "b-1",
      localOwnerId: "owner-1",
      node_type: "outcome",
      result_text: "Target Outcome",
      if_true_node_id: null,
      if_false_node_id: null,
    },
  ]);
  const [rootNodeId, setRootNodeId] = useState<string | null>("n-root");
  return (
    <div>
      <output data-testid="state">{JSON.stringify(nodes)}</output>
      <NodeEditor
        nodes={nodes}
        setNodes={setNodes}
        rootNodeId={rootNodeId}
        setRootNodeId={setRootNodeId}
        brainId="b-1"
        brainTitle="Debug Brain"
      />
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(<Harness />);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("NodeEditor delete undo", () => {
  it("restores the first deleted node and all incoming YES/NO links via toast Undo", () => {
    const nodeButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
      btn.textContent?.includes("Target Outcome"),
    );
    expect(nodeButtons.length).toBeGreaterThan(0);
    act(() => {
      nodeButtons[0].click();
    });

    const deleteButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Delete node"]',
    );
    const deleteBtn =
      deleteButtons[deleteButtons.length - 1] ??
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.textContent?.includes("Delete Node") || btn.className.includes("destructive"),
      );
    expect(deleteBtn).toBeTruthy();
    act(() => {
      deleteBtn!.click();
    });

    const parsedAfterDelete = JSON.parse(
      container.querySelector('[data-testid="state"]')!.textContent!,
    ) as Node[];
    expect(parsedAfterDelete.map((n) => n.id)).toEqual(["n-root"]);
    expect(parsedAfterDelete[0].if_true_node_id).toBeNull();
    expect(parsedAfterDelete[0].if_false_node_id).toBeNull();

    const deletedToastCall = mocks.toast.mock.calls.find(
      (call) => call[0]?.title === "Node deleted",
    );
    expect(deletedToastCall?.[0]?.action).toBeTruthy();

    // Render and click the toast Undo action twice to confirm immediate restore + idempotency.
    const actionEl = document.createElement("div");
    document.body.append(actionEl);
    const actionRoot = createRoot(actionEl);
    act(() => {
      actionRoot.render(deletedToastCall![0].action);
    });
    const undoBtn = actionEl.querySelector("button")!;
    act(() => {
      undoBtn.click();
      undoBtn.click();
    });

    const parsedAfterUndo = JSON.parse(
      container.querySelector('[data-testid="state"]')!.textContent!,
    ) as Node[];
    expect(parsedAfterUndo).toHaveLength(2);
    const restoredRoot = parsedAfterUndo.find((n) => n.id === "n-root")!;
    expect(restoredRoot.if_true_node_id).toBe("n-target");
    expect(restoredRoot.if_false_node_id).toBe("n-target");

    act(() => actionRoot.unmount());
    actionEl.remove();
  });
});
