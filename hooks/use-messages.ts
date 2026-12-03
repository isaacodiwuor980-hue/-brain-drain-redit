import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import { Conversation, Message } from "@/lib/types";
import { useEffect, useMemo } from "react";
import { useAuth } from "@/components/auth/AuthContext";

const STORES = {
  MESSAGES: "messages",
  CONVERSATIONS: "conversations",
};

export function useMessages(activeConversationId?: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const conversationsKey = useMemo(
    () => [STORES.CONVERSATIONS, ownerId ?? "signed-out"],
    [ownerId],
  );
  const messagesKey = useMemo(
    () => [STORES.MESSAGES, ownerId ?? "signed-out", activeConversationId],
    [ownerId, activeConversationId],
  );

  const { data: conversations = [], isLoading: isLoadingConversations } = useQuery({
    queryKey: conversationsKey,
    queryFn: async () => {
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
    },
  });

  const { data: messages = [], isLoading: isLoadingMessages } = useQuery({
    queryKey: messagesKey,
    queryFn: async () => {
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
    },
    enabled: Boolean(activeConversationId && ownerId),
  });

  const { mutateAsync: addConversation } = useMutation({
    mutationFn: async (conversation: Conversation) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a conversation.");
      const existing = await idb.getStrict<Conversation>(STORES.CONVERSATIONS, conversation.id);
      if (existing && existing.localOwnerId !== ownerId) throw new Error("Conversation ID is already in use.");
      await idb.putStrict(STORES.CONVERSATIONS, { ...conversation, localOwnerId: ownerId });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
  });

  const { mutateAsync: addMessage } = useMutation({
    mutationFn: async (message: Message) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before sending a local message.");
      const existingConversation = await idb.getStrict<Conversation>(STORES.CONVERSATIONS, message.conversationId);
      if (!existingConversation || existingConversation.localOwnerId !== ownerId) {
        throw new Error("Conversation not found for the active account.");
      }
      // These records remain local notes; they are not delivered to other people.
      await idb.putStrict(STORES.MESSAGES, { ...message, localOwnerId: ownerId });
      // 2. THEN fetch + update the conversation's lastMessage. Doing this
      //    inside the same mutation (rather than as a separate
      //    addConversation call) avoids the race where the conversation
      //    row isn't yet committed when we try to update it.
      const conversation = existingConversation;
      if (conversation.localOwnerId === ownerId) {
        await idb.putStrict(STORES.CONVERSATIONS, {
          ...conversation,
          lastMessage: message.content,
          lastMessageAt: message.createdAt,
        });
      }
      // Local message persistence is the source of truth. Analytics is
      // disabled during the privacy review and must never turn a successful
      // local write into a reported message-send failure.
      void trackEvent("message_sent", {
        conversationId: message.conversationId,
        contentLength: message.content.length,
      }).catch(() => undefined);
    },
    onSuccess: () => {
      // Invalidate BOTH stores so the Messages page (which reads both)
      // re-fetches and shows the new message + updated conversation row.
      void queryClient.invalidateQueries({ queryKey: messagesKey });
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
  });

  // Seed data
  useEffect(() => {
    if (!import.meta.env.DEV || !ownerId) return;
    const seed = async () => {
      const existing = await idb.getAllStrict<Conversation>(STORES.CONVERSATIONS);
      if (!existing.some((conversation) => conversation.localOwnerId === ownerId)) {
        const conv1Id = crypto.randomUUID();
        const conv2Id = crypto.randomUUID();
        const convs: Conversation[] = [
          {
            id: conv1Id,
            isDevelopmentSample: true,
            participantIds: ["user-1", "user-2"],
            lastMessage: "Hey, how is the brain builder coming along?",
            lastMessageAt: Date.now() - 3600000,
            unreadCount: 1,
          },
          {
            id: conv2Id,
            isDevelopmentSample: true,
            participantIds: ["user-1", "user-3"],
            lastMessage: "I just shared a new brain with you!",
            lastMessageAt: Date.now() - 7200000,
            unreadCount: 0,
          },
        ];

        const msgs: Message[] = [
          {
            id: crypto.randomUUID(),
            isDevelopmentSample: true,
            conversationId: conv1Id,
            senderId: "user-2",
            content: "Hey, how is the brain builder coming along?",
            createdAt: Date.now() - 3600000,
          },
          {
            id: crypto.randomUUID(),
            isDevelopmentSample: true,
            conversationId: conv2Id,
            senderId: "user-3",
            content: "I just shared a new brain with you!",
            createdAt: Date.now() - 7200000,
          },
        ];

        await Promise.all([
          idb.putAllStrict(STORES.CONVERSATIONS, convs.map((conversation) => ({ ...conversation, localOwnerId: ownerId }))),
          idb.putAllStrict(STORES.MESSAGES, msgs.map((message) => ({ ...message, localOwnerId: ownerId }))),
        ]);
        
        void queryClient.invalidateQueries({ queryKey: [STORES.CONVERSATIONS, ownerId ?? "signed-out"] });
        void queryClient.invalidateQueries({ queryKey: [STORES.MESSAGES, ownerId ?? "signed-out", activeConversationId] });
      }
    };
    seed();
  }, [queryClient, ownerId, activeConversationId]);

  return {
    conversations,
    isLoadingConversations,
    messages,
    isLoadingMessages,
    addConversation,
    addMessage,
  };
}
