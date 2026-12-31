import { useState, useEffect, useCallback, useRef } from "react";
import { Story } from "@/lib/types";
import { idb } from "@/lib/db";
import { expiredStoryIds, storiesForOwner } from "@/lib/story-owner-scope";
import { env } from "@/lib/env";
import { getAuthSession } from "@/lib/auth-token";
import {
  createSharedStory,
  deleteSharedStory,
  listSharedStories,
  markSharedStoryViewed,
} from "@/lib/api/stories";

interface StoryState {
  ownerId: string | null;
  items: Story[];
}

const sharedStoriesEnabled = env.apiEnabled && env.features.sharedStories;
// Reuse one immutable-by-convention empty list while the previous account's
// data is hidden during an account switch. A fresh [] here retriggers effects
// on every render and creates unnecessary timer churn.
const EMPTY_STORIES: Story[] = [];
// Browser timers clamp delays above the signed 32-bit timeout range.
const MAX_STORY_EXPIRY_TIMEOUT_MS = 2_147_000_000;

export function useStories(ownerId?: string) {
  const activeOwner = ownerId ?? null;
  const [state, setState] = useState<StoryState>({ ownerId: activeOwner, items: [] });
  const [isLoading, setIsLoading] = useState(Boolean(activeOwner));
  const [storiesError, setStoriesError] = useState<string | null>(null);
  const [nextLocalExpiryAt, setNextLocalExpiryAt] = useState<number | null>(null);
  const ownerRef = useRef<string | null>(activeOwner);

  useEffect(() => {
    ownerRef.current = activeOwner;
  }, [activeOwner]);

  // Do not render the prior account's data during a switch. Public shared
  // Stories are still scoped to the session that requested the latest list.
  const stories = state.ownerId === activeOwner ? state.items : EMPTY_STORIES;

  const loadStories = useCallback(async () => {
    const requestedOwner = activeOwner;
    setIsLoading(true);
    setStoriesError(null);
    try {
      const now = Date.now();
      let localStories: Story[] = [];
      try {
        localStories = await idb.getAllStrict<Story>("stories");
        // Expiry is storage hygiene, not permission to delete another
        // account's media. Only the requested owner's rows are cleanup
        // candidates, and an account switch cancels this cleanup.
        const ownedStories = requestedOwner
          ? localStories.filter((story) => story.userId === requestedOwner)
          : [];
        const expiredIds = expiredStoryIds(ownedStories, now);
        let cleanupRetryAt: number | null = null;
        if (expiredIds.length > 0 && ownerRef.current === requestedOwner) {
          try {
            // Story media is stored inside these local records as data URLs.
            // Remove only the active owner's expired rows so the 24-hour
            // expiry also releases the associated IndexedDB storage.
            await idb.deleteAll("stories", expiredIds);
          } catch (error) {
            // Keep valid Stories visible, but retry cleanup while this hook
            // remains mounted so expired media is not retained indefinitely.
            cleanupRetryAt = now + 60_000;
            console.warn("Could not purge expired local Stories", error);
          }
        }

        const nearestLocalExpiry = ownedStories.reduce((nearest, story) => {
          const expiresAt = story?.expiresAt;
          return Number.isFinite(expiresAt) && expiresAt > now
            ? Math.min(nearest, expiresAt)
            : nearest;
        }, Number.POSITIVE_INFINITY);
        const nextCleanupAt = Math.min(
          nearestLocalExpiry,
          cleanupRetryAt ?? Number.POSITIVE_INFINITY,
        );
        setNextLocalExpiryAt(Number.isFinite(nextCleanupAt) ? nextCleanupAt : null);
      } catch (error) {
        setNextLocalExpiryAt(null);
        // The API remains usable when local storage is unavailable. In local
        // mode the outer handler reports the genuine persistence failure.
        if (sharedStoriesEnabled) {
          console.warn("Could not inspect local Story storage for expiry", error);
        } else {
          throw error;
        }
      }

      let activeStories: Story[];
      if (sharedStoriesEnabled) {
        const session = await getAuthSession();
        if (requestedOwner && session && session.uid !== requestedOwner) {
          throw new Error("The active account changed. Refresh Stories to continue.");
        }
        activeStories = await listSharedStories(session?.token ?? null);
      } else {
        activeStories = storiesForOwner(localStories, requestedOwner, now);
      }

      activeStories = activeStories
        .filter((story) => Number.isFinite(story.expiresAt) && story.expiresAt > now)
        .sort((a, b) => {
          if (a.isViewed === b.isViewed) return b.createdAt - a.createdAt;
          return a.isViewed ? 1 : -1;
        });
      if (ownerRef.current === requestedOwner) {
        setState({ ownerId: requestedOwner, items: activeStories });
      }
    } catch (error) {
      if (ownerRef.current === requestedOwner) {
        setState({ ownerId: requestedOwner, items: [] });
        setStoriesError(error instanceof Error ? error.message : "Stories are temporarily unavailable.");
      }
      console.error("Failed to load Stories for the active account", error);
    } finally {
      if (ownerRef.current === requestedOwner) setIsLoading(false);
    }
  }, [activeOwner]);

  useEffect(() => {
    // Expire and purge media even when the Home feed stays open for the full
    // 24-hour Story window. Recompute after every feed update so the timer
    // always targets the nearest remaining Story expiry.
    const nextVisibleExpiryAt = stories.reduce(
      (nearest, story) => Number.isFinite(story.expiresAt)
        ? Math.min(nearest, story.expiresAt)
        : nearest,
      Number.POSITIVE_INFINITY,
    );
    const nextExpiryAt = Math.min(
      nextLocalExpiryAt ?? Number.POSITIVE_INFINITY,
      nextVisibleExpiryAt,
    );
    if (!Number.isFinite(nextExpiryAt)) return;

    const delay = Math.min(
      MAX_STORY_EXPIRY_TIMEOUT_MS,
      Math.max(0, nextExpiryAt - Date.now() + 1),
    );
    const timer = setTimeout(() => {
      void loadStories();
    }, delay);

    return () => clearTimeout(timer);
  }, [stories, nextLocalExpiryAt, loadStories]);

  useEffect(() => {
    // The callback awaits the active persistence source before committing state.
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

    const now = Date.now();
    const newStory: Story = {
      ...storyInput,
      id: crypto.randomUUID(),
      createdAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000,
      isViewed: false,
      isOwn: true,
    };

    if (sharedStoriesEnabled) {
      const session = await getAuthSession();
      if (!session?.token || session.uid !== activeOwner) {
        throw new Error("Your sign-in changed. Sign in again before publishing.");
      }
      const sharedStory = await createSharedStory({
        id: newStory.id,
        type: newStory.type,
        content: newStory.content,
        attachments: newStory.attachments,
        brainId: newStory.brainId,
      }, session.token);
      if (ownerRef.current === activeOwner) {
        setState((previous) => previous.ownerId === activeOwner
          ? { ...previous, items: [...previous.items.filter((item) => item.id !== sharedStory.id), sharedStory] }
          : previous);
      }
      return;
    }

    await idb.putStrict("stories", newStory);
    await loadStories();
  };

  const markAsViewed = useCallback(async (id: string) => {
    if (!activeOwner) return;
    if (sharedStoriesEnabled) {
      try {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== activeOwner) return;
        await markSharedStoryViewed(id, session.token);
      } catch (error) {
        // A view is non-critical to story delivery. Keep it unviewed locally
        // when the server could not confirm the mutation; next refresh can retry.
        console.warn("Could not sync the Story view state", error);
        return;
      }
      setState((previous) => previous.ownerId === activeOwner
        ? { ...previous, items: previous.items.map((item) => item.id === id ? { ...item, isViewed: true } : item) }
        : previous);
      return;
    }

    const story = await idb.getStrict<Story>("stories", id);
    if (!story || story.userId !== activeOwner) return;
    const updated = { ...story, isViewed: true };
    await idb.putStrict("stories", updated);
    setState((previous) => previous.ownerId === activeOwner
      ? { ...previous, items: previous.items.map((item) => item.id === id ? updated : item) }
      : previous);
  }, [activeOwner]);

  const deleteStory = useCallback(async (id: string) => {
    if (!activeOwner) throw new Error("Sign in or continue as a guest before deleting a Story.");
    const inState = stories.find((item) => item.id === id);
    const localMatch = inState ?? await idb.getStrict<Story>("stories", id);
    if (!localMatch) throw new Error("Story not found.");
    if (sharedStoriesEnabled) {
      if (localMatch.isOwn !== true && localMatch.userId !== activeOwner) {
        throw new Error("Only the active account's own Story can be deleted.");
      }
      const session = await getAuthSession();
      if (!session?.token || session.uid !== activeOwner) {
        throw new Error("Your sign-in changed. Sign in again before deleting this Story.");
      }
      await deleteSharedStory(id, session.token);
    } else {
      if (localMatch.userId !== activeOwner) {
        throw new Error("Only the active account's own Story can be deleted.");
      }
      await idb.deleteStrict("stories", id);
    }
    setState((previous) => previous.ownerId === activeOwner
      ? { ...previous, items: previous.items.filter((item) => item.id !== id) }
      : previous);
  }, [activeOwner, stories]);

  return {
    stories,
    isLoading,
    storiesError,
    isShared: sharedStoriesEnabled,
    addStory,
    deleteStory,
    markAsViewed,
    refresh: loadStories,
  };
}
