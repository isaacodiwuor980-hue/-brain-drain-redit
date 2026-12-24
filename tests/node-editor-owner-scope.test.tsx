/** @vitest-environment happy-dom */
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Node } from "@/lib/types";

const mock = vi.hoisted(() => ({
  toast: vi.fn(),
  putStrict: vi.fn(),
  getStrict: vi.fn(),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "alice", uid: "alice", displayName: "Alice" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/hooks/use-skills", () => ({ useSkills: () => ({ skills: [] }) }));
vi.mock("@/hooks/use-habits", () => ({
  useHabits: () => ({ habits: [], habitsByTopic: () => [] }),
}));
vi.mock("@/lib/db", () => ({ idb: { putStrict: mock.putStrict, getStrict: mock.getStrict } }));

import { NodeEditor } from "../NodeEditor";

const ownedNode: Node = {
  id: "owned-1",
  brain_id: "brain-1",
  localOwnerId: "alice",
  node_type: "question",
  question_text: "Owned question",
  if_true_node_id: null,
  if_false_node_id: null,
};
const foreignNode: Node = {
  ...ownedNode,
  id: "foreign-1",
  localOwnerId: "bob",
  question_text: "Foreign secret",
};
const legacyNode: Node = {
  ...ownedNode,
  id: "legacy-1",
  localOwnerId: undefined,
  question_text: "Legacy secret",
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let currentNodes: Node[] = [];
let currentRoot: string | null = null;

function Harness() {
  const [nodes, setNodes] = useState<Node[]>([ownedNode, foreignNode, legacyNode]);
  const [rootNodeId, setRootNodeId] = useState<string | null>("foreign-1");
  useEffect(() => {
    currentNodes = nodes;
    currentRoot = rootNodeId;
  }, [nodes, rootNodeId]);
  return (
    <NodeEditor
      nodes={nodes}
      setNodes={setNodes}
      rootNodeId={rootNodeId}
      setRootNodeId={setRootNodeId}
      brainId="brain-1"
    />
  );
}

async function renderEditor() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Harness />);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  currentNodes = [];
  currentRoot = null;
  mock.putStrict.mockResolvedValue(undefined);
  mock.getStrict.mockResolvedValue(undefined);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("NodeEditor owner scope", () => {
  it("hides foreign rows without dropping them and preserves them during edits", async () => {
    await renderEditor();

    expect(container.textContent).toContain("Nodes (1)");
    expect(container.textContent).not.toContain("Foreign secret");
    expect(container.textContent).not.toContain("Legacy secret");
    const input = container.querySelector('[data-testid="input-question-text"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "Edited owned question");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(currentNodes.find((node) => node.id === "owned-1")?.question_text).toBe("Edited owned question");
    expect(currentNodes.find((node) => node.id === "foreign-1")).toEqual(foreignNode);
    expect(currentNodes.find((node) => node.id === "legacy-1")).toEqual(legacyNode);
  });

  it("keeps foreign and legacy rows when deleting the owned node", async () => {
    await renderEditor();
    const deleteButton = container.querySelector('[data-testid="button-delete-node"]') as HTMLButtonElement;
    expect(deleteButton).toBeTruthy();
    await act(async () => {
      deleteButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(currentNodes.map((node) => node.id)).toEqual(["foreign-1", "legacy-1"]);
    expect(currentNodes.find((node) => node.id === "foreign-1")).toEqual(foreignNode);
    expect(currentNodes.find((node) => node.id === "legacy-1")).toEqual(legacyNode);
    expect(currentRoot).toBeNull();
  });

  it("can replace a foreign root only with an owned node", async () => {
    await renderEditor();
    const rootButton = container.querySelector('[data-testid="button-set-root"]') as HTMLButtonElement;
    expect(rootButton).toBeTruthy();
    await act(async () => {
      rootButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(currentRoot).toBe("owned-1");
  });
});
