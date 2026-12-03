import { useState, useEffect, useCallback, useRef } from "react";
import { Story } from "@/lib/types";
import { idb } from "@/lib/db";
import { storiesForOwner } from "@/lib/story-owner-scope";

interface StoryState {
  ownerId: string | null;
  items: Story[];
}

export function useStories(ownerId?: string) {
  const activeOwner = ownerId ?? null;
  const [state, setState] = useState<StoryState>({ ownerId: activeOwner, items: [] });
  const [isLoading, setIsLoading] = useState(Boolean(activeOwner));
  const ownerRef = useRef<string | null>(activeOwner);

  useEffect(() => {
    ownerRef.current = activeOwner;
  }, [activeOwner]);

  // A previous account's records are never rendered during an account switch,
  // even while the next account's IndexedDB read is still pending.
  const stories = state.ownerId === activeOwner && activeOwner ? state.items : [];

  const loadStories = useCallback(async () => {
    const requestedOwner = activeOwner;
    if (!requestedOwner) {
      setState({ ownerId: null, items: [] });
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const allStories = await idb.getAll<Story>("stories");
      const activeStories = storiesForOwner(allStories, requestedOwner);
      activeStories.sort((a, b) => {
        if (a.isViewed === b.isViewed) return b.createdAt - a.createdAt;
        return a.isViewed ? 1 : -1;
      });
      if (ownerRef.current === requestedOwner) {
        setState({ ownerId: requestedOwner, items: activeStories });
      }
    } catch (error) {
      if (ownerRef.current === requestedOwner) {
        setState({ ownerId: requestedOwner, items: [] });
      }
      console.error("Failed to load Stories for the active account", error);
    } finally {
      if (ownerRef.current === requestedOwner) setIsLoading(false);
    }
  }, [activeOwner]);

  useEffect(() => {
    // The callback awaits IndexedDB before committing owner-scoped state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadStories();
  }, [loadStories]);

  const addStory = async (storyInput: Omit<Story, "id" | "createdAt" | "expiresAt">) => {
    if (!activeOwner) throw new Error("Sign in before creating a Story.");
    if (storyInput.userId !== activeOwner) throw new Error("Story owner does not match the active account.");
    if (!storyInput.authorName) throw new Error("authorName is required");
    if (!storyInput.type || (storyInput.type !== "note" && storyInput.type !== "media")) {
      throw new Error('type must be "note" or "media"');
    }
    const newStory: Story = {
      ...storyInput,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      isViewed: false,
    };
    await idb.putStrict("stories", newStory);
    await loadStories();
  };

  const markAsViewed = useCallback(async (id: string) => {
    if (!activeOwner) return;
    const story = await idb.getStrict<Story>("stories", id);
    if (!story || story.userId !== activeOwner) return;
    const updated = { ...story, isViewed: true };
    await idb.putStrict("stories", updated);
    setState((previous) => previous.ownerId === activeOwner
      ? { ...previous, items: previous.items.map((item) => item.id === id ? updated : item) }
      : previous);
  }, [activeOwner]);

  return {
    stories,
    isLoading,
    addStory,
    markAsViewed,
    refresh: loadStories,
  };
}
