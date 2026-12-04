import { useState, useEffect, useCallback, useRef } from "react";
import { Story, StoryAttachment } from "@/lib/types";
import { idb } from "@/lib/db";
import { storiesForOwner } from "@/lib/story-owner-scope";
import { getAuthSession } from "@/lib/auth-token";
import { env } from "@/lib/env";
import { ApiError } from "@/lib/api-client";
import { createStory as createStoryApi, listPublicStories } from "@/lib/api/stories";
import { uploadStoryAttachment, deleteStoryAttachmentUpload } from "@/lib/firebase-storage";

interface StoryState {
  ownerId: string | null;
  items: Story[];
}

function isUncertainStoryWrite(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

export function useStories(ownerId?: string) {
  const activeOwner = ownerId ?? null;
  const [state, setState] = useState<StoryState>({ ownerId: activeOwner, items: [] });
  const [isLoading, setIsLoading] = useState(true);
  const ownerRef = useRef<string | null>(activeOwner);

  useEffect(() => {
    ownerRef.current = activeOwner;
  }, [activeOwner]);

  // A previous account's records are never rendered during an account switch,
  // even while the next account's local and cloud reads are still pending.
  const stories = state.ownerId === activeOwner ? state.items : [];

  const loadStories = useCallback(async () => {
    const requestedOwner = activeOwner;
    setIsLoading(true);
    let localStories: Story[] = [];
    if (requestedOwner) {
      try {
        const allStories = await idb.getAll<Story>("stories");
        localStories = storiesForOwner(allStories, requestedOwner).map((story) => ({
          ...story,
          deliveryState: story.deliveryState ?? "device_only",
        }));
      } catch {
        // Cloud Stories can still load when browser storage is blocked.
      }
    }

    let sharedStories: Story[] = [];
    if (env.apiEnabled) {
      try {
        const session = requestedOwner ? await getAuthSession().catch(() => null) : null;
        const token = session?.uid === requestedOwner ? session.token : null;
        const response = await listPublicStories(token);
        const localById = new Map(localStories.map((story) => [story.id, story]));
        sharedStories = response.stories.map((story) => ({
          ...story,
          isViewed: localById.get(story.id)?.isViewed ?? false,
          deliveryState: "shared",
        }));
      } catch {
        // Preserve local stories when Firebase is temporarily unavailable.
      }
    }

    const sharedIds = new Set(sharedStories.map((story) => story.id));
    const merged = [
      ...sharedStories,
      ...localStories.filter((story) => !sharedIds.has(story.id)),
    ];
    merged.sort((a, b) => {
      if (!!a.isViewed !== !!b.isViewed) return a.isViewed ? 1 : -1;
      return b.createdAt - a.createdAt;
    });

    if (ownerRef.current === requestedOwner) {
      setState({ ownerId: requestedOwner, items: merged });
      setIsLoading(false);
    }
  }, [activeOwner]);

  useEffect(() => {
    // The callback awaits both local and remote data before committing state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadStories();
  }, [loadStories]);

  const addStory = async (
    storyInput: Omit<Story, "id" | "createdAt" | "expiresAt" | "deliveryState"> & { id?: string },
    options: { publishPublic?: boolean } = {},
  ): Promise<Story> => {
    if (!activeOwner) throw new Error("Sign in before creating a Story.");
    if (storyInput.userId !== activeOwner) throw new Error("Story owner does not match the active account.");
    if (!storyInput.authorName) throw new Error("authorName is required");
    if (!storyInput.type || (storyInput.type !== "note" && storyInput.type !== "media")) {
      throw new Error('type must be "note" or "media"');
    }

    const createdAt = Date.now();
    const expiresAt = createdAt + 24 * 60 * 60 * 1000;
    const newStory: Story = {
      ...storyInput,
      id: storyInput.id ?? crypto.randomUUID(),
      createdAt,
      expiresAt,
      isViewed: false,
      deliveryState: "device_only",
      isPublic: false,
    };

    // Existing Brain links remain local-only until their visibility can be
    // checked and the corresponding Brain is migrated to Firestore.
    const session = await getAuthSession().catch(() => null);
    const canPublish = options.publishPublic === true && env.apiEnabled && session?.uid === activeOwner && Boolean(session.token) && !storyInput.brainId;
    if (canPublish) {
      const uploadedIds: string[] = [];
      const originalAttachments = newStory.attachments ?? [];
      const uploadedAttachments: StoryAttachment[] = [];
      try {
        for (const attachment of originalAttachments) {
          if (attachment.url.startsWith("data:") && (attachment.kind === "image" || attachment.kind === "file")) {
            const uploaded = await uploadStoryAttachment(activeOwner, newStory.id, attachment, expiresAt);
            uploadedIds.push(attachment.id);
            uploadedAttachments.push(uploaded);
          } else {
            uploadedAttachments.push(attachment);
          }
        }

        const response = await createStoryApi({
          id: newStory.id,
          type: newStory.type,
          content: newStory.content ?? "",
          ...(newStory.mediaUrl ? { mediaUrl: newStory.mediaUrl } : {}),
          ...(newStory.mediaType ? { mediaType: newStory.mediaType } : {}),
          attachments: uploadedAttachments,
        }, session!.token!);
        const sharedStory: Story = {
          ...response.story,
          isViewed: false,
          deliveryState: "shared",
          isPublic: true,
        };
        // The Story is confirmed in Firestore. A blocked local cache must not
        // turn the successful share into a failure.
        await idb.putStrict("stories", sharedStory).catch(() => undefined);
        await loadStories();
        return sharedStory;
      } catch (error) {
        if (isUncertainStoryWrite(error)) {
          // Firestore may have committed before a lost response. Do not delete
          // uploaded media or automatically retry an uncertain Story.
          newStory.attachments = uploadedAttachments.length ? uploadedAttachments : originalAttachments;
          newStory.deliveryState = "pending_verification";
        } else {
          // A validation/auth failure is known not to have committed a Story;
          // remove only objects uploaded by this attempt, then retain the
          // original local data URLs for the device-only copy.
          await Promise.all(uploadedIds.map((id) =>
            deleteStoryAttachmentUpload(activeOwner, newStory.id, id).catch(() => undefined),
          ));
          newStory.deliveryState = "device_only";
        }
      }
    }

    // Device-only fallback is durable before the UI reports a save.
    await idb.putStrict("stories", newStory);
    await loadStories();
    return newStory;
  };

  const markAsViewed = useCallback(async (id: string) => {
    if (!activeOwner) return;
    const story = await idb.getStrict<Story>("stories", id).catch(() => undefined);
    if (!story || story.userId !== activeOwner) {
      // Other creators' shared Stories are kept locally in the query state only.
      setState((previous) => previous.ownerId === activeOwner
        ? { ...previous, items: previous.items.map((item) => item.id === id ? { ...item, isViewed: true } : item) }
        : previous);
      return;
    }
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
