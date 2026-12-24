/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const store = vi.hoisted(() => ({
  getAllStrict: vi.fn(),
  getAllByIndexStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ idb: store }));
import { useBoards } from "./use-boards";

let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;
let api: ReturnType<typeof useBoards>;
let ownerId: string | undefined;
const aliceBoard = { id: "alice-board", ownerId: "alice", name: "Alice", createdAt: 1 };
const bobBoard = { id: "bob-board", ownerId: "bob", name: "Bob", createdAt: 2 };

function Probe() {
  const value = useBoards(ownerId);
  useEffect(() => { api = value; });
  return null;
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  ownerId = "alice";
  store.getAllStrict.mockResolvedValue([aliceBoard, bobBoard]);
  store.getAllByIndexStrict.mockImplementation(async (storeName: string, indexName: string, key: string) => {
    if (storeName === "boards" && indexName === "ownerId") {
      return [aliceBoard, bobBoard].filter((b) => b.ownerId === key);
    }
    return [];
  });
  store.getStrict.mockImplementation(async (_store: string, id: string) =>
    id === aliceBoard.id ? aliceBoard : id === bobBoard.id ? bobBoard : undefined);
  store.putStrict.mockResolvedValue(undefined);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => {
    root.render(<Probe />);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
});

describe("account-scoped bookmark boards", () => {
  it("lists only boards owned by the supplied account", () => {
    expect(api.boards.map((board) => board.id)).toEqual(["alice-board"]);
  });

  it("hides the previous account's boards immediately during account switching", async () => {
    await act(async () => {
      ownerId = "bob";
      root.render(<Probe />);
    });
    expect(api.boards.every((board) => board.ownerId === "bob")).toBe(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(api.boards.map((board) => board.id)).toEqual(["bob-board"]);
  });

  it("does not allow a user to pin into another account's board", async () => {
    await act(async () => {
      await expect(api.addPin("bob-board", "post-1")).rejects.toThrow(/active account/i);
    });
    expect(store.putStrict).not.toHaveBeenCalled();
  });

  it("writes new boards and pins with the active owner using strict storage", async () => {
    let boardId = "";
    await act(async () => { boardId = (await api.createBoard("  Reading list  ")) ?? ""; });
    expect(store.putStrict).toHaveBeenCalledWith("boards", expect.objectContaining({
      ownerId: "alice", name: "Reading list",
    }));
    store.getStrict.mockResolvedValueOnce({ id: boardId, ownerId: "alice", name: "Reading list", createdAt: 3 });
    await act(async () => { await api.addPin(boardId, "post-1"); });
    expect(store.putStrict).toHaveBeenLastCalledWith("pins", expect.objectContaining({
      boardId, postId: "post-1", ownerId: "alice",
    }));
  });
});
