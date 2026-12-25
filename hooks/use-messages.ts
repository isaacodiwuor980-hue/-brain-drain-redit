import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import { Conversation, Message } from "@/lib/types";
import { useEffect, useMemo, useState } from "react";
import { mergeMessageHistoryPages } from "@/lib/message-history";
import { useAuth } from "@/components/auth/AuthContext";
import { env } from "@/lib/env";
import { isGuestUser } from "@/lib/user-data";
import { getAuthSession } from "@/lib/auth-token";
import {
  createSharedConversation,
  isSharedMessagingFeatureDisabled,
  listSharedConversations,
  listSharedMessages,
  sendSharedMessage,
  type SharedMessagesPage,
} from "@/lib/api/messages";

const STORES = { MESSAGES: "messages", CONVERSATIONS: "conversations" };

type MessageHistoryPage = Pick<SharedMessagesPage, "messages" | "hasMore" | "nextCursor">;

type CreateConversationInput = Conversation | { recipientUsername: string };

export function useMessages(activeConversationId?: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const wantsShared = Boolean(env.apiEnabled && env.features.sharedMessaging && ownerId && user && !isGuestUser(user));
  const [sharedDisabledForOwner, setSharedDisabledForOwner] = useState<string | null>(null);
  const sharedFeatureDisabled = Boolean(ownerId && sharedDisabledForOwner === ownerId);
  const isShared = wantsShared && !sharedFeatureDisabled;

  const conversationsKey = useMemo(
    () => [STORES.CONVERSATIONS, ownerId ?? "signed-out"],
    [ownerId],
  );
  const messagesKey = useMemo(
    () => [STORES.MESSAGES, ownerId ?? "signed-out", activeConversationId],
    [ownerId, activeConversationId],
  );
  const latestMessagesKey = useMemo(
    () => [STORES.MESSAGES, ownerId ?? "signed-out", activeConversationId, "latest"],
    [ownerId, activeConversationId],
  );

  const loadLocalConversations = async () => {
    if (!ownerId) return [];
    const stored = await idb.getAllStrict<Conversation>(STORES.CONVERSATIONS);
    return stored.filter((conversation) =>
      conversation.localOwnerId === ownerId &&
      (import.meta.env.DEV || (
        conversation.isDevelopmentSample !== true &&
        conversation.id !== "conv-1" &&
        conversation.id !== "conv-2"
      ))
    );
  };
  const loadLocalMessages = async () => {
    if (!ownerId || !activeConversationId) return [];
    const stored = await idb.getAllStrict<Message>(STORES.MESSAGES);
    return stored.filter((message) =>
      message.conversationId === activeConversationId &&
      message.localOwnerId === ownerId &&
      (import.meta.env.DEV || (
        message.isDevelopmentSample !== true &&
        message.id !== "msg-1" &&
        message.id !== "msg-2"
      ))
    );
  };

  const { data: conversations = [], isLoading: isLoadingConversations, error: conversationsError } = useQuery<Conversation[]>({
    queryKey: conversationsKey,
    queryFn: async ({ signal }) => {
      if (!ownerId) return [];
      if (wantsShared && !sharedFeatureDisabled) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== ownerId) throw new Error("Sign in again to load conversations.");
        try {
          return await listSharedConversations(session.token, signal);
        } catch (error) {
          if (!isSharedMessagingFeatureDisabled(error)) throw error;
          setSharedDisabledForOwner(ownerId);
        }
      }
      return loadLocalConversations();
    },
    enabled: Boolean(ownerId),
    refetchInterval: isShared ? 15_000 : false,
  });

  const {
    data: messagePages,
    isLoading: isLoadingMessages,
    error: messagesError,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery<MessageHistoryPage, Error, InfiniteData<MessageHistoryPage, string | null>, typeof messagesKey, string | null>({
    queryKey: messagesKey,
    initialPageParam: null,
    queryFn: async ({ signal, pageParam }) => {
      if (!ownerId || !activeConversationId) {
        return { messages: [], hasMore: false, nextCursor: null };
      }
      if (wantsShared && !sharedFeatureDisabled) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== ownerId) throw new Error("Sign in again to load messages.");
        try {
          return await listSharedMessages(activeConversationId, session.token, {
            before: pageParam,
            signal,
          });
        } catch (error) {
          if (!isSharedMessagingFeatureDisabled(error)) throw error;
          setSharedDisabledForOwner(ownerId);
        }
      }
      return {
        messages: await loadLocalMessages(),
        hasMore: false,
        nextCursor: null,
      };
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(activeConversationId && ownerId),
    // This query is an immutable history snapshot. Polling an infinite query
    // refetches every page the user has loaded, so keep it stable and fetch
    // only additional pages when the user explicitly asks.
    refetchInterval: false,
    refetchOnWindowFocus: false,
  });

  // Poll only the newest bounded page. Keep the keyset-paginated history
  // untouched so opening a long conversation does not multiply requests every
  // five seconds by the number of pages already loaded.
  const {
    data: latestMessagesPage,
    error: latestMessagesError,
  } = useQuery<MessageHistoryPage>({
    queryKey: latestMessagesKey,
    queryFn: async ({ signal }) => {
      if (!ownerId || !activeConversationId) {
        return { messages: [], hasMore: false, nextCursor: null };
      }
      if (wantsShared && !sharedFeatureDisabled) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== ownerId) {
          throw new Error("Sign in again to load messages.");
        }
        try {
          return await listSharedMessages(activeConversationId, session.token, {
            before: null,
            signal,
          });
        } catch (error) {
          if (!isSharedMessagingFeatureDisabled(error)) throw error;
          setSharedDisabledForOwner(ownerId);
        }
      }
      return {
        messages: await loadLocalMessages(),
        hasMore: false,
        nextCursor: null,
      };
    },
    enabled: Boolean(isShared && activeConversationId && ownerId && messagePages?.pages.length),
    initialData: () => messagePages?.pages[0],
    initialDataUpdatedAt: () => queryClient.getQueryState(messagesKey)?.dataUpdatedAt,
    staleTime: 5_000,
    refetchInterval: isShared && activeConversationId ? 5_000 : false,
  });

  const messages = useMemo(
    () => mergeMessageHistoryPages(
      messagePages?.pages ?? [],
      isShared ? latestMessagesPage : undefined,
    ),
    [messagePages, latestMessagesPage, isShared],
  );

  const { mutateAsync: addConversation } = useMutation<Conversation, Error, CreateConversationInput>({
    mutationFn: async (input) => {
      if (!ownerId) throw new Error("Sign in before creating a conversation.");
      if ("recipientUsername" in input) {
        if (!wantsShared || sharedFeatureDisabled) {
          throw new Error("Shared messaging is not enabled. Create a local conversation instead.");
        }
        const session = await getAuthSession();
        if (!session?.token || session.uid !== ownerId) throw new Error("Your sign-in changed. Sign in again.");
        try {
          return await createSharedConversation(input.recipientUsername, session.token);
        } catch (error) {
          if (isSharedMessagingFeatureDisabled(error)) setSharedDisabledForOwner(ownerId);
          throw error;
        }
      }
      const existing = await idb.getStrict<Conversation>(STORES.CONVERSATIONS, input.id);
      if (existing && existing.localOwnerId !== ownerId) throw new Error("Conversation ID is already in use.");
      const local = { ...input, localOwnerId: ownerId, isShared: false };
      await idb.putStrict(STORES.CONVERSATIONS, local);
      return local;
    },
    onSuccess: (conversation) => {
      queryClient.setQueryData<Conversation[]>(conversationsKey, (old = []) => {
        const without = old.filter((item) => item.id !== conversation.id);
        return [conversation, ...without];
      });
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
  });

  const { mutateAsync: addMessage } = useMutation<Message, Error, Message>({
    mutationFn: async (message) => {
      if (!ownerId) throw new Error("Sign in before sending a message.");
      const sharedConversation = queryClient.getQueryData<Conversation[]>(conversationsKey)
        ?.find((item) => item.id === message.conversationId)?.isShared === true;
      if (sharedConversation) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== ownerId) throw new Error("Your sign-in changed. Sign in again.");
        const response = await sendSharedMessage(message.conversationId, {
          id: message.id,
          content: message.content,
        }, session.token);
        return response.message;
      }

      const existingConversation = await idb.getStrict<Conversation>(STORES.CONVERSATIONS, message.conversationId);
      if (!existingConversation || existingConversation.localOwnerId !== ownerId) {
        throw new Error("Conversation not found for the active account.");
      }
      await idb.putStrict(STORES.MESSAGES, { ...message, localOwnerId: ownerId });
      await idb.putStrict(STORES.CONVERSATIONS, {
        ...existingConversation,
        lastMessage: message.content,
        lastMessageAt: message.createdAt,
      });
      void trackEvent("message_sent", {
        conversationId: message.conversationId,
        contentLength: message.content.length,
      }).catch(() => undefined);
      return message;
    },
    onSuccess: (message) => {
      const conversationIsShared = queryClient
        .getQueryData<Conversation[]>(conversationsKey)
        ?.find((item) => item.id === message.conversationId)?.isShared === true;
      if (conversationIsShared) {
        const latestKey = [STORES.MESSAGES, ownerId ?? "signed-out", message.conversationId, "latest"];
        queryClient.setQueryData<MessageHistoryPage>(latestKey, (old) => {
          const byId = new Map((old?.messages ?? []).map((item) => [item.id, item]));
          byId.set(message.id, message);
          return {
            messages: [...byId.values()].sort((a, b) =>
              a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
            hasMore: old?.hasMore ?? false,
            nextCursor: old?.nextCursor ?? null,
          };
        });
        // Refresh only the newest bounded page; never refetch all shared history pages.
        void queryClient.invalidateQueries({ queryKey: latestKey });
      } else {
        // Local conversations use the infinite-query history as their source of truth.
        // Refresh that local snapshot so a successful write appears immediately.
        void queryClient.invalidateQueries({
          queryKey: [STORES.MESSAGES, ownerId ?? "signed-out", message.conversationId],
        });
      }
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
    onError: (_error, variables) => {
      const conversationIsShared = queryClient
        .getQueryData<Conversation[]>(conversationsKey)
        ?.find((item) => item.id === variables.conversationId)?.isShared === true;
      // Never automatically replay after an uncertain transport result. Refresh
      // only the local history or shared latest page to discover committed writes.
      void queryClient.invalidateQueries({
        queryKey: conversationIsShared
          ? [STORES.MESSAGES, ownerId ?? "signed-out", variables.conversationId, "latest"]
          : [STORES.MESSAGES, ownerId ?? "signed-out", variables.conversationId],
      });
    },
  });

  useEffect(() => {
    if (!import.meta.env.DEV || !ownerId || isShared) return;
    let cancelled = false;
    const seed = async () => {
      const existing = await idb.getAllStrict<Conversation>(STORES.CONVERSATIONS);
      if (cancelled) return;
      if (!existing.some((conversation) => conversation.localOwnerId === ownerId)) {
        const conv1Id = crypto.randomUUID();
        const conv2Id = crypto.randomUUID();
        const convs: Conversation[] = [
          {
            id: conv1Id, isDevelopmentSample: true, participantIds: ["user-1", "user-2"],
            lastMessage: "Hey, how is your MindSpool Brain coming along?", lastMessageAt: Date.now() - 3600000, unreadCount: 1,
          },
          {
            id: conv2Id, isDevelopmentSample: true, participantIds: ["user-1", "user-3"],
            lastMessage: "I just shared a new brain with you!", lastMessageAt: Date.now() - 7200000, unreadCount: 0,
          },
        ];
        const msgs: Message[] = [
          {
            id: crypto.randomUUID(), isDevelopmentSample: true, conversationId: conv1Id, senderId: "user-2",
            content: "Hey, how is your MindSpool Brain coming along?", createdAt: Date.now() - 3600000,
          },
          {
            id: crypto.randomUUID(), isDevelopmentSample: true, conversationId: conv2Id, senderId: "user-3",
            content: "I just shared a new brain with you!", createdAt: Date.now() - 7200000,
          },
        ];
        await Promise.all([
          idb.putAllStrict(STORES.CONVERSATIONS, convs.map((conversation) => ({ ...conversation, localOwnerId: ownerId }))),
          idb.putAllStrict(STORES.MESSAGES, msgs.map((message) => ({ ...message, localOwnerId: ownerId }))),
        ]);
        if (!cancelled) void queryClient.invalidateQueries({ queryKey: conversationsKey });
      }
    };
    void seed().catch(() => undefined);
    return () => { cancelled = true; };
  }, [queryClient, ownerId, isShared, conversationsKey]);

  const queryError = conversationsError ?? messagesError ?? latestMessagesError;
  const messagingError = queryError instanceof Error ? queryError.message : null;

  return {
    conversations,
    isLoadingConversations,
    messages,
    isLoadingMessages,
    messagingError,
    isShared,
    hasOlderMessages: isShared && Boolean(hasNextPage),
    isLoadingOlderMessages: isFetchingNextPage,
    loadOlderMessages: fetchNextPage,
    addConversation,
    addMessage,
  };
}
