import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain, Node } from "./types";

const mock = vi.hoisted(() => ({
  getStrict: vi.fn(),
  getAllStrict: vi.fn(),
}));

vi.mock("./db", () => ({ idb: mock }));

import { loadLocalBrainData } from "./local-brain-access";

const OWNER = "owner-a";
const brain = (overrides: Partial<Brain> = {}): Brain => ({
  id: "brain-1",
  localOwnerId: OWNER,
  title: "Owned brain",
  category: "test",
  description: "",
  created_at: 1,
  root_node_id: "node-1",
  ...overrides,
});
const node = (overrides: Partial<Node> = {}): Node => ({
  id: "node-1",
  brain_id: "brain-1",
  localOwnerId: OWNER,
  node_type: "question",
  question_text: "Continue?",
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mock.getStrict.mockImplementation((store: string, id: string) =>
    Promise.resolve(store === "brains" && id === brain().id ? brain() : undefined),
  );
  mock.getAllStrict.mockResolvedValue([node()]);
});

describe("owner-checked local Brain loading", () => {
  it("fails closed before reading when no account is resolved", async () => {
    await expect(loadLocalBrainData("brain-1", null)).rejects.toThrow(/sign in/i);
    expect(mock.getStrict).not.toHaveBeenCalled();
  });

  it("returns only the active owner's Brain and owned nodes", async () => {
    mock.getAllStrict.mockResolvedValue([
      node(),
      node({ id: "other-node", brain_id: "other-brain", localOwnerId: "owner-b" }),
    ]);
    await expect(loadLocalBrainData("brain-1", OWNER)).resolves.toEqual({
      brain: brain(),
      nodes: [node()],
    });
  });

  it("rejects a foreign Brain without reading its nodes", async () => {
    mock.getStrict.mockResolvedValue(brain({ localOwnerId: "owner-b" }));
    await expect(loadLocalBrainData("brain-1", OWNER)).rejects.toThrow(/another or unverified/i);
    expect(mock.getAllStrict).not.toHaveBeenCalled();
  });

  it("rejects a foreign or malformed node claiming the requested Brain", async () => {
    mock.getAllStrict.mockResolvedValue([node({ localOwnerId: "owner-b" })]);
    await expect(loadLocalBrainData("brain-1", OWNER)).rejects.toThrow(/nodes/i);
    mock.getAllStrict.mockResolvedValue([{ id: "broken", brain_id: "brain-1" }]);
    await expect(loadLocalBrainData("brain-1", OWNER)).rejects.toThrow(/nodes/i);
  });

  it("rechecks Brain ownership and metadata after the node read", async () => {
    mock.getStrict
      .mockResolvedValueOnce(brain())
      .mockResolvedValueOnce(brain({ __cloudMetadataOnly: true } as Partial<Brain>));
    await expect(loadLocalBrainData("brain-1", OWNER)).rejects.toThrow(/changed ownership or visibility/i);
  });

  it("does not convert a strict storage failure into an empty Brain", async () => {
    mock.getStrict.mockRejectedValue(new Error("storage blocked"));
    await expect(loadLocalBrainData("brain-1", OWNER)).rejects.toThrow("storage blocked");
  });
});
