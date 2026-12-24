import { useState, useEffect, useCallback } from "react";
import { idb } from "@/lib/db";
import type { Board, Pin } from "@/lib/types";

interface BoardState {
  ownerId: string | undefined;
  items: Board[];
  isLoading: boolean;
}

/** Local boards are private to one verified device account. */
export function useBoards(userId: string | undefined) {
  const [state, setState] = useState<BoardState>({
    ownerId: undefined,
    items: [],
    isLoading: Boolean(userId),
  });

  // Never render a previous account's collection while a new owner's read is
  // in flight, including during same-tab account switching.
  const boards = state.ownerId === userId && userId ? state.items : [];
  const isLoading = Boolean(userId) && (state.ownerId !== userId || state.isLoading);

  const refresh = useCallback(async () => {
    if (!userId) {
      setState({ ownerId: undefined, items: [], isLoading: false });
      return;
    }
    try {
      const all = await idb.getAllByIndexStrict<Board>("boards", "ownerId", userId);
      const owned = all
        .filter((board) => board.ownerId === userId)
        .sort((a, b) => b.createdAt - a.createdAt);
      setState({ ownerId: userId, items: owned, isLoading: false });
    } catch (error) {
      setState({ ownerId: userId, items: [], isLoading: false });
      throw error;
    }
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    if (!userId) return () => { cancelled = true; };

    void idb.getAllByIndexStrict<Board>("boards", "ownerId", userId).then((all) => {
      if (cancelled) return;
      setState({
        ownerId: userId,
        items: all.filter((board) => board.ownerId === userId).sort((a, b) => b.createdAt - a.createdAt),
        isLoading: false,
      });
    }).catch(() => {
      if (!cancelled) setState({ ownerId: userId, items: [], isLoading: false });
    });

    return () => { cancelled = true; };
  }, [userId]);

  const createBoard = useCallback(async (name: string) => {
    if (!userId) throw new Error("Sign in or continue as a guest before creating a board.");
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) throw new Error("Board names must be 1–80 characters.");
    const id = crypto.randomUUID();
    const existing = await idb.getStrict<Board>("boards", id);
    if (existing) throw new Error("Could not allocate a unique board ID.");
    const newBoard: Board = { id, ownerId: userId, name: cleanName, createdAt: Date.now() };
    await idb.putStrict("boards", newBoard);
    setState((previous) => ({
      ownerId: userId,
      items: [...(previous.ownerId === userId ? previous.items : []), newBoard]
        .sort((a, b) => b.createdAt - a.createdAt),
      isLoading: false,
    }));
    return newBoard.id;
  }, [userId]);

  const addPin = useCallback(async (boardId: string, postId: string) => {
    if (!userId) throw new Error("Sign in or continue as a guest before saving a post.");
    if (!boardId || !postId) throw new Error("Board and post are required.");
    const board = await idb.getStrict<Board>("boards", boardId);
    if (!board || board.ownerId !== userId) throw new Error("Board not found for the active account.");
    const existingPins = await idb.getAllByIndexStrict<{ id: string; boardId: string; postId: string; ownerId: string }>(
      "pins",
      "boardId",
      boardId,
    );
    if (existingPins.some((pin) => pin.boardId === boardId && pin.postId === postId && pin.ownerId === userId)) {
      return;
    }
    await idb.putStrict("pins", {
      id: crypto.randomUUID(),
      boardId,
      postId,
      ownerId: userId,
      createdAt: Date.now(),
    });
  }, [userId]);

  /**
   * Board contents for the Saved screen's Collections tab. Pins are read on
   * demand (one board at a time) via the boardId index so opening Saved never
   * scans every pin across boards.
   */
  const loadPins = useCallback(async (boardId: string): Promise<Pin[]> => {
    if (!userId) return [];
    const board = await idb.getStrict<Board>("boards", boardId);
    if (!board || board.ownerId !== userId) return [];
    const pins = await idb.getAllByIndexStrict<Pin>("pins", "boardId", boardId);
    return pins
      .filter((pin) => pin.boardId === boardId && pin.ownerId === userId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [userId]);

  return { boards, createBoard, addPin, loadPins, isLoading, refresh };
}
