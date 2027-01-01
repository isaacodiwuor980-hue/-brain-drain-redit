import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useAppNavigation } from "@/components/layout/navigation-context";
import { useMessages } from "@/hooks/use-messages";
import { useAuth } from "@/components/auth/AuthContext";
import { useDatabase } from "@/hooks/use-database";
import { formatDistanceToNow } from "date-fns";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Send, MessageSquare, MessageSquarePlus, ArrowLeft, BrainCircuit, ImageOff } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Conversation, Message } from "@/lib/types";
import { useToast } from "@/hooks/use-toast";
import {
  exceedsMessageContentLimit,
  isOwnMessage,
  localParticipantIds,
  otherParticipantId,
  participantInitials,
  selfSenderId,
  MAX_MESSAGE_CONTENT_LENGTH,
} from "@/lib/message-identity";

// ── Brain-attachment markup ─────────────────────────────────────
// Messages can embed a brain reference using the compact markup
//   [brain:ID|title]
// The renderer (renderMessageContent below) detects this and renders
// an inline brain card instead of the raw markup. Messages remain plain
// text; media attachments require a separate storage/rendering contract
// and are intentionally disabled until that contract exists.
const BRAIN_MARKUP_RE = /\[brain:([a-f0-9-]{36})\|([^\]]+)\]/g;
const LEGACY_IMAGE_DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi;

function sanitizeLegacyImageDataUrls(content: string): string {
  return content.replace(LEGACY_IMAGE_DATA_URL_RE, "[legacy image attachment unavailable]");
}

function sanitizeMessagePreview(content: string): string {
  return sanitizeLegacyImageDataUrls(content).replace(BRAIN_MARKUP_RE, "[Brain card]");
}

function renderMessageContent(content: string, onOpenBrain?: (brainId: string) => void) {
  // Older local versions serialized photo data URIs into the text body.
  // Preserve the message while avoiding enormous, non-renderable base64 text.
  const displayContent = sanitizeLegacyImageDataUrls(content);
  const parts: Array<{ type: "text" | "brain"; text: string; brainId?: string; at: number }> = [];
  let lastIndex = 0;
  BRAIN_MARKUP_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BRAIN_MARKUP_RE.exec(displayContent)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: "text", text: displayContent.slice(lastIndex, match.index), at: lastIndex });
    }
    parts.push({ type: "brain", text: match[2], brainId: match[1], at: match.index });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < displayContent.length) {
    parts.push({ type: "text", text: displayContent.slice(lastIndex), at: lastIndex });
  }
  if (parts.length === 0) return displayContent;
  return parts.map((p) => {
    const partKey = `${p.type}-${p.at}`;
    if (p.type === "brain") {
      return (
        <button
          key={partKey}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenBrain?.(p.brainId!);
          }}
          className="inline-flex items-center gap-1.5 bg-primary/10 text-primary border border-primary/20 rounded-lg px-2 py-1 text-xs font-medium hover:bg-primary/20 transition-colors my-0.5"
        >
          <BrainCircuit className="w-3.5 h-3.5" />
          <span className="truncate max-w-[180px]">{p.text}</span>
        </button>
      );
    }
    return <span key={partKey}>{p.text}</span>;
  });
}

export function MessagesPage() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [newMessage, setNewMessage] = useState("");
  const {
    conversations,
    messages: storedMessages,
    addConversation,
    addMessage,
    isShared,
    isLoadingConversations,
    messagingError,
    hasOlderMessages,
    isLoadingOlderMessages,
    loadOlderMessages,
  } = useMessages(activeId || undefined);
  const { localBrains: brains } = useDatabase();
  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const [newChatUser, setNewChatUser] = useState("");
  const [isBrainPickerOpen, setIsBrainPickerOpen] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const navigate = useAppNavigation();
  const sendInFlightRef = useRef(false);
  const pendingMessageRef = useRef<{
    ownerId: string | null;
    conversationId: string;
    content: string;
    id: string;
    createdAt: number;
  } | null>(null);
  const pendingConversationRef = useRef<{
    ownerId: string | null;
    participantId: string;
    id: string;
  } | null>(null);
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  // Open a conversation automatically when navigated here with ?conversationId=...
  // (PostCard's "Send to followers" and CommunityPage's Invite/Message buttons
  // all route here after creating a DM so the user lands on the live chat).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const cid = params.get("conversationId");
    if (cid) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate mount-sync of the URL conversationId param → open the conversation; refactoring to derived state would change behavior (one-time deep-link trigger + URL cleanup side effect).
      setActiveId(cid);
      // Clean the URL so refresh / share doesn't keep re-applying it.
      try {
        window.history.replaceState(null, "", window.location.pathname);
      } catch {
        // ignore
      }
    }
  }, []);

  // No automated "brain push" conversations are fabricated. Only locally
  // stored conversations created on this device appear in this list.
  const combinedConversations: Conversation[] = conversations;
  const activeConversation = combinedConversations.find((conversation) => conversation.id === activeId);
  const isBrainChat = false;
  const messages: Message[] = storedMessages;

  const handleOpenBrainPicker = () => {
    if (isShared) {
      toast({
        title: "Brain attachments unavailable",
        description: "Shared conversations support text only until secure media delivery is enabled.",
        variant: "destructive",
      });
      return;
    }
    if (brains.length === 0) {
      toast({ title: "No brains yet", description: "Create a brain in the Library first, then attach it here.", duration: 4000 });
      return;
    }
    setIsBrainPickerOpen(true);
  };

  const handleSend = async () => {
    const content = newMessage.trim();
    if (!content || !activeId || isBrainChat) return;
    if (exceedsMessageContentLimit(content)) {
      toast({ title: "Message too long", description: "Messages are limited to 5,000 characters.", variant: "destructive" });
      return;
    }
    if (!ownerId) {
      toast({ title: "Account unavailable", description: "Select an account before sending a message.", variant: "destructive" });
      return;
    }
    if (sendInFlightRef.current) return;

    const existing = pendingMessageRef.current;
    if (
      !existing ||
      existing.ownerId !== ownerId ||
      existing.conversationId !== activeId ||
      existing.content !== content
    ) {
      pendingMessageRef.current = {
        ownerId,
        conversationId: activeId,
        content,
        id: crypto.randomUUID(),
        createdAt: Date.now(),
      };
    }
    const pending = pendingMessageRef.current;
    if (!pending) return;

    sendInFlightRef.current = true;
    setIsSending(true);
    try {
      await addMessage({
        id: pending.id,
        conversationId: activeId,
        senderId: selfSenderId(ownerId),
        content: pending.content,
        createdAt: pending.createdAt,
      });
      setNewMessage("");
      pendingMessageRef.current = null;
    } catch (error) {
      // Retain the stable message ID so retrying an uncertain write is idempotent.
      toast({ title: "Couldn't send message", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      sendInFlightRef.current = false;
      setIsSending(false);
    }
  };

  const handleStartConversation = async () => {
    const participantId = newChatUser.trim().replace(/^@/, "");
    if (!participantId || sendInFlightRef.current) return;
    if (!ownerId) {
      toast({ title: "Account unavailable", description: "Select an account before starting a conversation.", variant: "destructive" });
      return;
    }

    if (
      !isShared &&
      (
        !pendingConversationRef.current ||
        pendingConversationRef.current.ownerId !== ownerId ||
        pendingConversationRef.current.participantId !== participantId
      )
    ) {
      pendingConversationRef.current = {
        ownerId,
        participantId,
        id: `new-conv-${crypto.randomUUID()}`,
      };
    }

    sendInFlightRef.current = true;
    setIsSending(true);
    try {
      const conversation = isShared
        ? await addConversation({ recipientUsername: participantId })
        : await addConversation({
            id: pendingConversationRef.current!.id,
            participantIds: localParticipantIds(ownerId, participantId),
            lastMessage: "",
            lastMessageAt: Date.now(),
            unreadCount: 0,
          });
      setActiveId(conversation.id);
      setIsNewChatOpen(false);
      setNewChatUser("");
      pendingConversationRef.current = null;
      pendingMessageRef.current = null;
    } catch (error) {
      // Keep the local conversation ID so an uncertain retry cannot create a duplicate.
      toast({ title: "Couldn't start conversation", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      sendInFlightRef.current = false;
      setIsSending(false);
    }
  };

  // Insert a brain-card markup into the message input. The renderer
  // (renderMessageContent) detects [brain:ID|title] and renders an
  // inline card. The user can keep typing around it.
  const handleAttachBrain = (brainId: string, brainTitle: string) => {
    const markup = `[brain:${brainId}|${brainTitle}]`;
    const nextMessage = newMessage.trim() ? `${newMessage} ${markup}` : markup;
    if (nextMessage.length > MAX_MESSAGE_CONTENT_LENGTH) {
      toast({ title: "Message too long", description: "Remove some text before attaching this Brain.", variant: "destructive" });
      return;
    }
    setNewMessage(nextMessage);
    setIsBrainPickerOpen(false);
    toast({ title: "Brain attached", description: `"${brainTitle}" added to your message. Press send when ready.`, duration: 3000 });
  };

  const handleOpenBrain = (brainId: string) => {
    // Navigate to the library with the brain pre-selected. The Library
    // page reads ?brainId=… on mount and opens the brain drawer.
    navigate(`/library?brainId=${encodeURIComponent(brainId)}`);
  };

  const activeView = activeId ? "chat" : "list";

  return (
    <div className="flex h-full max-h-[100dvh] overflow-hidden flex-col">
      <div role="status" className="border-b border-border/50 bg-muted/30 px-4 py-1.5 text-[11px] leading-snug text-muted-foreground">
        {isShared ? "Messages are synced through the secure server. You can start chats with users who follow you or whom you follow." : "Conversations are saved on this device only. They are not delivered to other people or synced to other devices."}
      </div>
      {messagingError && <p role="alert" className="px-4 py-2 text-xs text-destructive">{messagingError}</p>}
      <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* List Column */}
      <div className={`w-full md:w-80 lg:w-96 border-r border-border/50 flex flex-col ${activeView === "chat" ? "hidden md:flex" : "flex"}`}>
        <div className="p-4 border-b border-border/50 flex items-center justify-between">
          <h1 className="text-xl font-bold">{isShared ? "Messages" : "Local Conversations"}</h1>
          <Dialog open={isNewChatOpen} onOpenChange={setIsNewChatOpen}>
            <DialogTrigger asChild>
              <Button size="icon" aria-label={isShared ? "Start a message" : "Start local conversation"} variant="ghost" disabled={isLoadingConversations}>
                <MessageSquarePlus className="w-5 h-5" />
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{isShared ? "New Message" : "New Local Conversation"}</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 pt-4">
                <Input 
                  placeholder={isShared ? "Username (you must follow each other)" : "Conversation label (not delivered to a user)"} 
                  maxLength={80}
                  disabled={isSending}
                  value={newChatUser}
                  onChange={(e) => setNewChatUser(e.target.value)}
                />
                <Button className="w-full" onClick={handleStartConversation} disabled={isSending || !newChatUser.trim()}>
                  Start Conversation
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
        <ScrollArea className="flex-1">
          <div className="p-2 space-y-1">
            {combinedConversations.length === 0 ? (
              <div className="text-center p-8 text-muted-foreground">
                <MessageSquare className="w-8 h-8 mx-auto mb-4 opacity-20" />
                <p>No conversations yet.</p>
              </div>
            ) : (
              combinedConversations.map((conv) => {
                 const isBrain = conv.id.startsWith("brain-");
                 return (
                <button
                  key={conv.id}
                  onClick={() => setActiveId(conv.id)}
                  aria-current={activeId === conv.id ? "true" : undefined}
                  className={`w-full flex items-center gap-3 p-3 rounded-[16px] text-left transition-colors hover:bg-accent/50 ${
                    activeId === conv.id ? "bg-accent" : ""
                  }`}
                >
                  <Avatar className={isBrain ? "bg-primary/20 text-primary" : ""}>
                    {isBrain ? <BrainCircuit className="w-5 h-5 m-auto" /> : <AvatarFallback>{participantInitials(conv.participantIds, ownerId)}</AvatarFallback>}
                  </Avatar>
                  <div className="flex-1 overflow-hidden">
                    <div className="flex justify-between items-baseline mb-1">
                      <span className="font-semibold text-sm truncate flex items-center gap-1">
                        {otherParticipantId(conv.participantIds, ownerId) || "User"}
                        {isBrain && <span className="text-[10px] text-primary uppercase font-mono tracking-tighter">System Push</span>}
                      </span>
                      <span className="text-[10px] text-muted-foreground whitespace-nowrap ml-2">
                        {formatDistanceToNow(conv.lastMessageAt, { addSuffix: true })}
                      </span>
                    </div>
                    <p className={`text-sm truncate ${isBrain ? "text-primary/70 font-mono" : "text-muted-foreground"}`}>{sanitizeMessagePreview(conv.lastMessage)}</p>
                  </div>
                  {conv.unreadCount > 0 && (
                    <div className="bg-primary text-primary-foreground text-xs font-bold rounded-full w-5 h-5 flex items-center justify-center">
                      {conv.unreadCount}
                    </div>
                  )}
                </button>
               );
            }))}
          </div>
        </ScrollArea>
      </div>

      {/* Chat Column */}
      <div className={`flex-1 flex flex-col bg-background ${activeView === "list" ? "hidden md:flex" : "flex"}`}>
        {activeId ? (
          <>
            <div className="h-16 border-b border-border/50 flex items-center px-4 gap-3">
              <Button size="icon" aria-label="Back to conversation list" variant="ghost" className="md:hidden" onClick={() => setActiveId(null)}>
                 <ArrowLeft className="w-5 h-5" />
              </Button>
              <Avatar className={`w-8 h-8 ${isBrainChat ? 'bg-primary/20 text-primary' : ''}`}>
                 {isBrainChat ? <BrainCircuit className="w-4 h-4 m-auto" /> : <AvatarFallback>{participantInitials(activeConversation?.participantIds, ownerId)}</AvatarFallback>}
              </Avatar>
              <span className="font-semibold">{(activeConversation ? otherParticipantId(activeConversation.participantIds, ownerId) : null) || (activeId.startsWith('new-conv') ? "New User" : "User")}</span>
              {isBrainChat && <span className="text-[10px] bg-primary/10 text-primary px-2 py-1 rounded-md font-mono uppercase tracking-widest ml-2">Brain Push Channel</span>}
            </div>

            {/* Battleground context banner — shown when this conversation was
                started from a shared post. Lets participants jump back to the
                original post while the long-running discussion evolves. */}
            {activeConversation?.originPostId && (
              <button
                type="button"
                onClick={() => setLocation(`/?postId=${encodeURIComponent(activeConversation.originPostId!)}`)}
                className="text-left w-full px-4 py-3 border-b border-border/50 bg-muted/30 hover:bg-muted/50 transition-colors group cursor-pointer"
                aria-label="Open the original post this conversation started from"
              >
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <BrainCircuit className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold mb-0.5">
                      Battleground context — started from a post by {activeConversation.originPostAuthor || "Unknown"}
                    </div>
                    <p className="text-[13px] text-foreground/80 line-clamp-2 group-hover:text-foreground transition-colors">
                      {activeConversation.originPostSnippet || "View original post"}
                    </p>
                  </div>
                  <span className="text-[12px] text-primary font-semibold shrink-0 self-center group-hover:underline">
                    View →
                  </span>
                </div>
              </button>
            )}
            
            <ScrollArea className="flex-1 p-4">
              <div className="space-y-4">
                {hasOlderMessages && (
                  <div className="flex justify-center pb-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isLoadingOlderMessages}
                      onClick={() => { void loadOlderMessages(); }}
                    >
                      {isLoadingOlderMessages ? "Loading earlier messages…" : "Load earlier messages"}
                    </Button>
                  </div>
                )}
                {messages.map((msg) => {
                  const isMe = isOwnMessage(msg, ownerId);
                  return (
                    <div key={msg.id} data-testid="message-bubble" data-message-id={msg.id} className={`flex ${isMe ? "justify-end" : "justify-start"}`}>
                      <div
                        className={`max-w-[80%] rounded-[16px] px-4 py-2 text-sm ${
                          isBrainChat
                            ? "bg-primary/10 text-primary border border-primary/20 font-mono"
                            : isMe
                              ? "bg-primary text-primary-foreground rounded-tr-sm"
                              : "bg-muted text-foreground rounded-tl-sm"
                        }`}
                      >
                        {isBrainChat ? msg.content : renderMessageContent(msg.content, handleOpenBrain)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
            
            <div className="p-4 border-t border-border/50 bg-background">
              {isBrainChat ? (
                <div className="text-center text-xs text-muted-foreground font-mono bg-muted/30 p-3 rounded-md">
                   This is an automated cognitive push channel. Replies are disabled.
                </div>
              ) : (
                <form 
                  onSubmit={(e) => { e.preventDefault(); void handleSend(); }}
                  className="flex gap-2"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Attach brain"
                    title={isShared ? "Brain attachments are unavailable in shared conversations." : "Attach a Brain card"}
                    className="shrink-0"
                    disabled={isShared || isSending}
                    onClick={handleOpenBrainPicker}
                  >
                    <BrainCircuit className="w-5 h-5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Photo attachments unavailable"
                    title="Photo attachments aren't supported yet. Messages are limited to text (up to 5,000 characters)."
                    className="shrink-0"
                    disabled
                  >
                    <ImageOff className="w-5 h-5" />
                  </Button>
                  <Input
                    title="Photo attachments aren't supported yet. Messages are limited to text (up to 5,000 characters)."
                    placeholder={isShared ? "Write a message..." : "Type a local note..."}
                    maxLength={MAX_MESSAGE_CONTENT_LENGTH}
                    disabled={isSending}
                    value={newMessage}
                    onChange={(e) => {
                      pendingMessageRef.current = null;
                      setNewMessage(e.target.value);
                    }}
                    className="flex-1"
                  />
                  <Button type="submit" size="icon" aria-label="Send message" disabled={isSending || !newMessage.trim()}>
                    <Send className="w-4 h-4" />
                  </Button>
                </form>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
            <MessageSquarePlus className="w-12 h-12 mb-4 opacity-20" />
            <p>{isShared ? "Select a conversation or start a message" : "Select a local conversation or create one on this device"}</p>
          </div>
        )}
      </div>

      </div>
      {/* Brain picker — opens when the user taps the BrainCircuit icon in
          the composer. */}
      <Dialog open={isBrainPickerOpen} onOpenChange={setIsBrainPickerOpen}>
        <DialogContent className="max-w-md rounded-[20px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BrainCircuit className="w-5 h-5 text-primary" />
              Attach a brain
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 max-h-[60vh] overflow-y-auto -mx-2 px-2 space-y-1">
            {brains.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                You have no brains yet. Create one in the Library first.
              </p>
            ) : (
              brains.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => handleAttachBrain(b.id, b.title)}
                  className="w-full flex items-center gap-3 p-3 rounded-[12px] text-left hover:bg-accent/60 transition-colors border border-transparent hover:border-border/50"
                >
                  <div className="w-9 h-9 rounded-[10px] bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <BrainCircuit className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-sm truncate">{b.title}</div>
                    {b.category && (
                      <div className="text-xs text-muted-foreground truncate">{b.category}</div>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
