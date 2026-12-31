import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { format, formatDistanceToNow } from "date-fns";
import {
  ArrowBigDown,
  ArrowBigUp,
  CalendarDays,
  MapPin,
  Users,
  MessageCircle,
  MoreHorizontal,
  BrainCircuit,
  Bookmark,
  Share,
  Send,
  Link as LinkIcon,
  ExternalLink,
  Repeat,
  CircleHelp,
  MessageSquare,
  StickyNote,
  Trash2,
} from "lucide-react";
import { Brain, Post } from "@/lib/types";
import { noteSurfaceClass } from "@/lib/note-backgrounds";
import { cn } from "@/lib/utils";
import { sanitizeHtml } from "@/lib/sanitize-html";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CommentThreadModal } from "./CommentThreadModal";
import { useToast } from "@/hooks/use-toast";
import { trackEvent } from "@/lib/analytics";
import { useLocation } from "wouter";
import { useProfile } from "@/hooks/use-profile";
import { useAuth } from "@/components/auth/AuthContext";
import { loadLocalBrainData } from "@/lib/local-brain-access";
import { useBoards } from "@/hooks/use-boards";
import { useSavedPosts } from "@/hooks/use-saved-posts";
import { triggerHaptic, confettiSuppressed } from "@/lib/device";
import { rollVoteRewardTier } from "@/lib/vote-reward";
import { useSocial } from "@/hooks/use-social";
import { useCommunities } from "@/hooks/use-communities";
import { useMessages } from "@/hooks/use-messages";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { POST_TIERS } from "@/lib/post-tiers";
import { useWeightedPostVote } from "@/hooks/use-weighted-post-vote";
import { useRepost } from "@/hooks/use-repost";
import { postVoteActionCopy } from "@/lib/post-vote-action-copy";
import { hidePostLocally, reportPostLocally } from "@/lib/local-post-prefs";
import { sendPostReport } from "@/lib/api/post-reports";
import type { WeightedVoteDirection, WeightedVoteTier } from "@/lib/api/weighted-votes";
import { deleteMyLocalPost } from "@/hooks/use-my-posts";
import { TaggedText } from "./TaggedText";

// Duplicate-post/Room and direct-message delivery are not verified.
const UNSAFE_POST_SHARING_ENABLED = false;

// PERF-002: confetti is dynamically imported only when a CELEBRATION (4%) or
// JACKPOT (1%) vote fires. Previously it was a static import, which put 227
// lines of canvas code into every PostCard on the feed even though 95% of
// votes never trigger confetti. The isConfettiAllowed() check is inlined
// below so the 80% LIGHT tier doesn't need to load the module at all.

const BrainChatRuntime = lazy(() =>
  import("@/components/runtime/BrainChatRuntime").then((module) => ({
    default: module.BrainChatRuntime,
  })),
);

interface PostCardProps {
  post: Post;
  onReact: (postId: string, type: string) => void;
  authorName?: string;
  authorAvatar?: string;
  onAnswerQuestion?: (questionPost: Post) => void;
}

export function PostCard({
  post,
  authorName = "Anonymous",
  authorAvatar,
  onAnswerQuestion,
}: PostCardProps) {
  const [isCommentsOpen, setIsCommentsOpen] = useState(false);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [activeBrain, setActiveBrain] = useState<Brain | null>(null);
  const [isBrainOpen, setIsBrainOpen] = useState(false);

  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
  // Task 4: "Share to" picker state
  const [isShareToOpen, setIsShareToOpen] = useState(false);
  const [shareToRecipient, setShareToRecipient] = useState(""); // follower username
  const [pendingVoteDirection, setPendingVoteDirection] = useState<WeightedVoteDirection | null>(
    null,
  );
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeletingPost, setIsDeletingPost] = useState(false);

  const { toast } = useToast();
  const offline = useOnlineStatus() === "offline";
  const weightedVote = useWeightedPostVote(post.id);
  const repost = useRepost(post, offline);
  const votesEnabled =
    weightedVote.isAvailable && !weightedVote.isFetching && !offline && post.localOnly !== true;

  // LEVER 1 variable-reward roll, applied only after the server confirms an
  // upvote activation (see lib/vote-reward.ts for the tier contract). The
  // confetti module is loaded lazily and only for the 5% top tiers.
  const applyVoteReward = useCallback(async (clientX: number, clientY: number) => {
    const tier = rollVoteRewardTier();
    const suppressed = confettiSuppressed();
    if (tier === "celebration" || tier === "jackpot") {
      if (!suppressed) {
        try {
          const confetti = await import("@/lib/confetti");
          if (tier === "jackpot") {
            confetti.spawnJackpotBurst(clientX, clientY);
          } else {
            confetti.spawnCelebrationBurst(clientX, clientY);
          }
        } catch {
          // The burst is a bonus — the haptic and toast below still reward.
        }
      }
      triggerHaptic(suppressed ? "heavy" : "success");
      toast(
        tier === "jackpot"
          ? { title: "Jackpot!", description: "A rare one — share the moment if it made you smile." }
          : { title: "Celebration!", description: "That vote deserved a little sparkle." },
      );
      return;
    }
    if (tier === "success") {
      triggerHaptic("success");
      return;
    }
    // LIGHT tier: when confetti-style effects are suppressed, upgrade the
    // haptic so the reward is never zero-feeling.
    triggerHaptic(suppressed ? "medium" : "light");
  }, [toast]);
  const [, setLocation] = useLocation();
  const { profile } = useProfile();
  const { user } = useAuth();
  const activeUserId = user?.uid ?? user?.id ?? null;
  const canDeleteLocalPost = Boolean(
    activeUserId && post.localOnly === true && post.localOwnerId === activeUserId,
  );

  const handleConfirmDeleteLocalPost = async () => {
    if (!activeUserId || !canDeleteLocalPost || isDeletingPost) return;
    setIsDeletingPost(true);
    try {
      await deleteMyLocalPost(activeUserId, post.id);
      setIsDeleteDialogOpen(false);
      toast({
        title: "Post deleted from this device",
        description: "It will no longer appear in your feed.",
      });
    } catch (error) {
      toast({
        title: "Could not delete post",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsDeletingPost(false);
    }
  };
  const activeUserIdRef = useRef(activeUserId);
  useEffect(() => {
    activeUserIdRef.current = activeUserId;
  }, [activeUserId]);
  const profileMatchesActiveUser = Boolean(activeUserId && profile?.id === activeUserId);
  const localOwnerId = profileMatchesActiveUser ? activeUserId : null;
  // Never synthesize an identity for a share/repost mutation. Wait for the
  // authenticated profile ID and let the handler fail closed while loading.
  const currentUserId = profileMatchesActiveUser ? profile?.id ?? null : null;
  const { boards, createBoard, addPin } = useBoards(localOwnerId ?? undefined);
  const { isSaved, toggleSaved } = useSavedPosts(
    localOwnerId ?? undefined,
    localOwnerId ? profile?.bookmarkedPostIds : undefined,
  );
  const { addPost } = useSocial();
  const { communities } = useCommunities();
  const { addConversation, addMessage } = useMessages();
  const isUpvoted = weightedVote.state?.reaction?.direction === "upvote";
  const isDownvoted = weightedVote.state?.reaction?.direction === "downvote";
  const upvoteActionCopy = postVoteActionCopy("upvote", {
    offline,
    checking: weightedVote.isFetching,
    available: weightedVote.isAvailable,
    requiresAuthentication: weightedVote.requiresAuthentication,
    configured: weightedVote.isConfigured,
    serviceError: weightedVote.hasServiceError,
  });
  const downvoteActionCopy = postVoteActionCopy("downvote", {
    offline,
    checking: weightedVote.isFetching,
    available: weightedVote.isAvailable,
    requiresAuthentication: weightedVote.requiresAuthentication,
    configured: weightedVote.isConfigured,
    serviceError: weightedVote.hasServiceError,
  });

  // A tap that can't vote says why; tooltips don't exist on a phone.
  const startVote = (direction: WeightedVoteDirection) => {
    if (votesEnabled) {
      setPendingVoteDirection(direction);
      return;
    }
    const copy = direction === "upvote" ? upvoteActionCopy : downvoteActionCopy;
    toast({
      title: post.localOnly ? "No voting on device-only posts" : copy.label,
      description: post.localOnly
        ? "Only you can see this post, and people can't vote on their own posts."
        : copy.title,
    });
  };

  const isBookmarked = isSaved(post.id);

  const postShareUrl = `${window.location.origin}/?postId=${encodeURIComponent(post.id)}`;

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const el = document.createElement("textarea");
      el.value = text;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.left = "-9999px";
      document.body.appendChild(el);
      el.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(el);
      return copied;
    }
  };

  const handleCopyPostLink = async (description = "Post link copied to clipboard.") => {
    if (post.localOnly) {
      toast({
        title: "Device-only post",
        description: "This post is stored only on this device and has no shareable link.",
        variant: "destructive",
      });
      return false;
    }
    const copied = await copyText(postShareUrl);
    toast({
      title: copied ? "Link copied" : "Copy unavailable",
      description: copied ? description : "Clipboard access was blocked by your browser.",
      variant: copied ? "default" : "destructive",
    });
    if (copied) {
      void trackEvent("post_share", { postId: post.id, method: "copy" });
    }
    return copied;
  };

  const handleSharePost = async () => {
    if (post.localOnly) {
      toast({
        title: "Device-only post",
        description: "This post is stored only on this device and cannot be shared with other people.",
        variant: "destructive",
      });
      return;
    }
    const shareData = {
      title: `Check out this post from ${authorName}`,
      text: (post.content || "").substring(0, 100),
      url: postShareUrl,
    };

    try {
      if (navigator.share) {
        await navigator.share(shareData);
        void trackEvent("post_share", { postId: post.id, method: "native" });
      } else {
        await handleCopyPostLink(
          "Sharing is unavailable here, so the post link was copied instead.",
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        await handleCopyPostLink("Sharing was interrupted, so the post link was copied instead.");
      }
    }
  };

  const handleModerationWait = async (action: "Report Post" | "Hide Post") => {
    triggerHaptic("warning");
    void trackEvent("post_moderation_waiting", { postId: post.id, action });
    if (action === "Hide Post") {
      // Hide post locally — remove from the user's feed immediately and persist on this device.
      const result = hidePostLocally(post.id);
      if (result.ok) {
        toast({ title: "Post hidden", description: "This post will no longer appear in your feed." });
      } else {
        toast({ title: "Couldn't hide post", description: "Please try again.", variant: "destructive" });
      }
    } else if (post.localOnly !== true && await sendPostReport(post.id, currentUserId)) {
      toast({ title: "Report sent", description: "A moderator will review this post." });
    } else {
      // Not sent: keep a note here and say so plainly.
      const result = reportPostLocally(post.id);
      if (!result.ok) {
        toast({ title: "Couldn't report post", description: "Please try again.", variant: "destructive" });
      } else if (result.added) {
        toast({ title: "Saved on this device", description: "This report was not sent to a moderation team." });
      } else {
        toast({ title: "Already reported", description: "You've already reported this post." });
      }
    }
  };

  // Task 4a: "Share as post" = real repost on the user's own feed (visible to followers).
  const handleShareAsPost = async () => {
    if (!UNSAFE_POST_SHARING_ENABLED || !currentUserId || post.localOnly === true) return;
    triggerHaptic("medium");
    try {
      const repost: Post = {
        id: crypto.randomUUID(),
        userId: currentUserId,
        topicId: post.topicId,
        content: post.content,
        postType: "post",
        reactions: { upvote: 0, downvote: 0, repost: 0 },
        userReactions: {},
        commentCount: 0,
        repostCount: 0,
        createdAt: Date.now(),
        authorName: profile?.displayName || "Me",
        mediaUrls: post.mediaUrls,
        brainId: post.brainId,
        answeredPostId: post.id,
        answeredQuestionTitle: `Repost of ${authorName}'s post`,
      };
      await addPost(repost);
      toast({ title: "Shared to your feed", description: "Your followers can now see this post." });
      void trackEvent("post_share", { postId: post.id, method: "repost" });
    } catch (error) {
      toast({
        title: "Couldn't share",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  // Task 4b: "Share to" = send to a circle/community OR directly to a follower (DM).
  const handleShareToCircle = async (communityId: string, communityName: string) => {
    if (!UNSAFE_POST_SHARING_ENABLED || !currentUserId || post.localOnly === true) return;
    triggerHaptic("medium");
    try {
      const shared: Post = {
        id: crypto.randomUUID(),
        userId: currentUserId,
        topicId: post.topicId,
        content: post.content,
        postType: "post",
        reactions: { upvote: 0, downvote: 0, repost: 0 },
        userReactions: {},
        commentCount: 0,
        repostCount: 0,
        // eslint-disable-next-line react-hooks/purity -- Date.now() inside an async event handler (handleShareToCircle); fires only on user action, never during render.
        createdAt: Date.now(),
        authorName: profile?.displayName || "Me",
        mediaUrls: post.mediaUrls,
        brainId: post.brainId,
        communityId,
        communityName,
        answeredPostId: post.id,
        answeredQuestionTitle: `Shared to ${communityName}`,
      };
      await addPost(shared);
      toast({
        title: `Shared to ${communityName}`,
        description: "The post has been shared to the Circle.",
      });
      void trackEvent("post_share", { postId: post.id, method: "circle", communityId });
      setIsShareToOpen(false);
    } catch (error) {
      toast({
        title: "Couldn't share",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleShareToFollower = async () => {
    if (!UNSAFE_POST_SHARING_ENABLED || !currentUserId || post.localOnly === true) return;
    const recipient = shareToRecipient.trim();
    if (!recipient) {
      toast({
        title: "Enter a username",
        description: "Type the follower you want to send this post to.",
        variant: "destructive",
      });
      return;
    }
    triggerHaptic("medium");
    try {
      const conversationId = `dm-${crypto.randomUUID()}`;
      await addConversation({
        id: conversationId,
        participantIds: [currentUserId, recipient],
        lastMessage: `Shared a post: ${(post.content || "").slice(0, 50)}...`,
        lastMessageAt: Date.now(),
        unreadCount: 0,
      });
      await addMessage({
        id: crypto.randomUUID(),
        conversationId,
        senderId: currentUserId,
        content: `${postShareUrl}\n\n${post.content || ""}`.trim(),
        createdAt: Date.now(),
      });
      toast({
        title: `Sent to ${recipient}`,
        description: "The post was sent as a direct message.",
      });
      void trackEvent("post_share", { postId: post.id, method: "dm", recipient });
      setIsShareToOpen(false);
      setShareToRecipient("");
    } catch (error) {
      toast({
        title: "Couldn't send",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  /**
   * Saves live in IndexedDB (store `saved_posts`) through the one saved-posts
   * store. The previous implementation PATCHed the whole profile document,
   * which the strict `/api/me/profile` schema rejects — so signed-in saves
   * always failed. There is no bookmark column server-side, so the toast says
   * "on this device" rather than promising sync.
   */
  const handleToggleBookmark = async () => {
    if (!profile) return;
    try {
      const nowSaved = await toggleSaved(post);
      toast({
        title: nowSaved ? "Saved on this device" : "Removed from saved",
        description: nowSaved ? "Find it in Saved." : undefined,
      });
    } catch {
      toast({
        title: "Couldn't update saved posts",
        description: "Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleRunBrain = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!post.brainId) return;
    try {
      const requestedOwnerId = activeUserIdRef.current;
      const data = await loadLocalBrainData(post.brainId, requestedOwnerId);
      if (data && activeUserIdRef.current === requestedOwnerId &&
          data.brain.id === post.brainId && data.brain.localOwnerId === requestedOwnerId) {
        setActiveBrain(data.brain);
        setIsBrainOpen(true);
      } else {
        toast({
          title: "Brain Not Found",
          description: "This brain module could not be loaded for the active account.",
          variant: "destructive",
        });
      }
    } catch {
      toast({
        title: "Brain unavailable",
        description: "This brain is not available to the active account on this device.",
        variant: "destructive",
      });
    }
  };

  const navigateToProfile = () => {
    setLocation(`/profile?userId=${post.userId}`);
  };

  const handlePinToBoard = async (boardId?: string) => {
    if (boardId) {
      await addPin(boardId, post.id);
      toast({ title: "Pinned", description: `Added to board` });
      setIsSaveModalOpen(false);
    } else if (newBoardName.trim()) {
      const id = await createBoard(newBoardName);
      if (id) {
        await addPin(id, post.id);
        toast({ title: "Pinned", description: `Added to new board: ${newBoardName}` });
        setIsSaveModalOpen(false);
        setNewBoardName("");
      }
    }
  };

  return (
    <>
      <Card className="p-4 sm:p-5 rounded-2xl border border-border/40 bg-card hover:bg-muted/[0.04] transition-colors duration-200 w-full overflow-hidden shadow-none">
        <div className="flex gap-3 sm:gap-3.5">
          <div className="flex flex-col items-center">
            <Avatar
              className="w-10 h-10 ring-1 ring-border/50 cursor-pointer hover:opacity-90 transition-opacity shrink-0"
              onClick={navigateToProfile}
            >
              <AvatarImage src={authorAvatar} alt={authorName} />
              <AvatarFallback className="bg-muted text-foreground font-semibold text-sm">
                {(authorName || "?").substring(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="w-[2px] h-full min-h-6 bg-border/60 rounded-full mt-2" />
          </div>

          <div className="flex-1 min-w-0 pb-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                <button
                  type="button"
                  className="font-bold text-[15px] leading-5 text-foreground hover:underline cursor-pointer max-w-full truncate tracking-tight text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                  onClick={navigateToProfile}
                >
                  {authorName}
                </button>
                {post.mentions && post.mentions.length > 0 && (
                  <span className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground min-w-0">
                    <span>with</span>
                    {post.mentions.map((person, index) => (
                      <span key={person.username} className="inline-flex items-center">
                        {index > 0 && <span className="mr-1">,</span>}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setLocation(
                              person.id
                                ? `/profile?userId=${encodeURIComponent(person.id)}`
                                : `/search?q=${encodeURIComponent(`@${person.username}`)}`,
                            );
                          }}
                          className="font-semibold text-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                        >
                          {person.displayName !== person.username
                            ? person.displayName
                            : `@${person.username}`}
                        </button>
                      </span>
                    ))}
                  </span>
                )}
                <span className="text-muted-foreground/60 text-[13px]">·</span>
                <span className="text-muted-foreground text-[13px] sm:text-[14px] whitespace-nowrap hover:underline cursor-pointer">
                  {formatDistanceToNow(post.createdAt, { addSuffix: true })}
                </span>
                {post.localOnly && (
                  <Badge
                    variant="outline"
                    className="shrink-0 text-[10px] h-5 px-1.5 rounded-full border-border/60 text-muted-foreground"
                  >
                    Device only
                  </Badge>
                )}
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Post options"
                    className="w-7 h-7 rounded-full shrink-0 text-muted-foreground hover:text-foreground hover:bg-muted/50"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="rounded-xl border-border/50">
                  <DropdownMenuItem onClick={() => void handleToggleBookmark()}>
                    <Bookmark className={`w-4 h-4 mr-2 ${isBookmarked ? "fill-current text-amber-500" : ""}`} />
                    {isBookmarked ? "Remove from saved" : "Save post"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setIsSaveModalOpen(true)}>
                    <Bookmark className="w-4 h-4 mr-2" /> Save to collection
                  </DropdownMenuItem>
                  {canDeleteLocalPost && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() => setIsDeleteDialogOpen(true)}
                      >
                        <Trash2 className="w-4 h-4 mr-2" /> Delete post
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => handleModerationWait("Report Post")}>
                    Report
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleModerationWait("Hide Post")}>
                    Hide
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <div className="mt-1 space-y-2.5">
              {/* Question Post Styling (Reddit / Quora style) */}
              {post.postType === "question" && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {post.communityName &&
                      (post.communityId ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setLocation(`/circles/${encodeURIComponent(post.communityId!)}`);
                          }}
                          className="inline-flex items-center bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 text-[11px] font-semibold h-5 px-2 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          c/{post.communityName}
                        </button>
                      ) : (
                        <Badge
                          variant="secondary"
                          className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border-none text-[11px] font-semibold h-5 px-2 rounded-full"
                        >
                          c/{post.communityName}
                        </Badge>
                      ))}
                    <Badge
                      variant="outline"
                      className="bg-amber-500/5 text-amber-600 dark:text-amber-400 border-amber-500/30 text-[10px] font-bold h-4.5 px-1.5 rounded-full"
                    >
                      <CircleHelp className="w-3 h-3 mr-1" /> Question
                    </Badge>
                  </div>
                  <h3 className="font-bold text-[16px] sm:text-[17px] text-foreground leading-snug tracking-tight">
                    <TaggedText text={post.content} mentions={post.mentions} />
                  </h3>
                  {post.questionDetails && (
                    <div className="p-3 bg-muted/20 border-l-2 border-amber-500/40 rounded-r-xl text-[14px] text-muted-foreground leading-relaxed whitespace-pre-wrap break-words">
                      <TaggedText text={post.questionDetails} mentions={post.mentions} />
                    </div>
                  )}
                </div>
              )}

              {/* Answer Post Styling (Quora style) */}
              {post.postType === "answer" && (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {post.communityName &&
                      (post.communityId ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setLocation(`/circles/${encodeURIComponent(post.communityId!)}`);
                          }}
                          className="inline-flex items-center bg-sky-500/10 hover:bg-sky-500/20 text-sky-600 dark:text-sky-400 text-[11px] font-semibold h-5 px-2 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          c/{post.communityName}
                        </button>
                      ) : (
                        <Badge
                          variant="secondary"
                          className="bg-sky-500/10 text-sky-600 dark:text-sky-400 border-none text-[11px] font-semibold h-5 px-2 rounded-full"
                        >
                          c/{post.communityName}
                        </Badge>
                      ))}
                    <Badge
                      variant="outline"
                      className="bg-sky-500/5 text-sky-600 dark:text-sky-400 border-sky-500/30 text-[10px] font-bold h-4.5 px-1.5 rounded-full"
                    >
                      <MessageSquare className="w-3 h-3 mr-1" /> Answer
                    </Badge>
                  </div>

                  {post.answeredQuestionTitle && (
                    <div className="p-3 bg-sky-500/5 border-l-3 border-sky-500 rounded-r-xl space-y-1">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400">
                        Answer to Question
                      </p>
                      <p className="text-[14px] font-semibold text-foreground leading-snug">
                        {post.answeredQuestionTitle}
                      </p>
                    </div>
                  )}

                  <p className="whitespace-pre-wrap text-[15px] leading-[1.48] text-foreground/95 break-words font-normal tracking-normal">
                    <TaggedText text={post.content} mentions={post.mentions} />
                  </p>
                </div>
              )}

              {/* Standard Post Styling */}
              {(!post.postType || post.postType === "post") && (
                <div className="space-y-2">
                  {post.title && (
                    <h3 className="font-bold text-[18px] leading-tight text-foreground tracking-tight">
                      <TaggedText text={post.title} mentions={post.mentions} />
                    </h3>
                  )}
                  {post.tags && post.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pb-1">
                      {post.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setLocation(`/search?q=${encodeURIComponent(tag)}`);
                          }}
                          className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="whitespace-pre-wrap text-[15px] leading-[1.48] text-foreground/95 break-words font-normal tracking-normal">
                    <TaggedText text={post.content} mentions={post.mentions} />
                  </p>
                </div>
              )}

              {/* Part 2 Task 1: Note Post — inline-visible photo/text/html.
                  Rectangular card, content shown directly (no tap-to-reveal). */}
              {post.postType === "note" && (
                <div className={cn("space-y-2", noteSurfaceClass(post.noteBackground))}>
                  <Badge
                    variant="outline"
                    className="bg-emerald-500/5 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[10px] font-bold px-1.5 rounded-full"
                  >
                    <StickyNote className="w-3 h-3 mr-1" /> Note
                  </Badge>
                  {post.content && post.content !== "Note" && (
                    <p className="whitespace-pre-wrap text-[15px] leading-[1.48] text-foreground/95 break-words">
                      <TaggedText text={post.content} mentions={post.mentions} />
                    </p>
                  )}
                  {post.noteAttachments?.map((att, i) => (
                    <div
                      key={i}
                      className="border border-border/50 rounded-[16px] overflow-hidden bg-card"
                    >
                      {att.type === "photo" && (
                        // aspect-[4/3]: reserves layout space before the
                        // photo loads — max-h alone let it pop in and shift
                        // everything below (CLS).
                        <img
                          src={att.data}
                          alt={att.caption || "Note photo"}
                          className="w-full aspect-[4/3] max-h-96 object-cover"
                          loading="lazy"
                        />
                      )}
                      {att.type === "text" && (
                        <div className="p-3 text-[14px] whitespace-pre-wrap text-foreground/90">
                          <TaggedText text={att.data} mentions={post.mentions} />
                        </div>
                      )}
                      {att.type === "html" && (
                        // B2 XSS fix: user-supplied HTML is allowlist-sanitized
                        // before innerHTML rendering (stored-XSS vector closed).
                        <div
                          className="p-3 text-[13px] font-mono whitespace-pre-wrap text-foreground/80 overflow-x-auto"
                          dangerouslySetInnerHTML={{ __html: sanitizeHtml(att.data) }}
                        />
                      )}
                      {att.caption && (
                        <div className="px-3 py-2 border-t border-border/50 text-xs text-muted-foreground">
                          {att.caption}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {post.event && (
                <div className="rounded-2xl border border-primary/20 bg-primary/5 p-3.5 space-y-2.5 mt-2">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-primary/15 flex items-center justify-center text-primary shrink-0">
                      <CalendarDays className="w-4.5 h-4.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                        Event
                      </p>
                      <h3 className="font-semibold text-[15px] leading-5 break-words">
                        {post.event.title}
                      </h3>
                    </div>
                  </div>
                  <div className="grid gap-2 text-[13px] text-muted-foreground sm:grid-cols-2">
                    <div className="flex items-center gap-2">
                      <CalendarDays className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span>
                        {Number.isNaN(new Date(post.event.startsAt).getTime())
                          ? "Date to be announced"
                          : format(new Date(post.event.startsAt), "EEE, MMM d · p")}
                      </span>
                    </div>
                    {post.event.location && (
                      <div className="flex items-center gap-2 min-w-0">
                        <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
                        <span className="truncate">{post.event.location}</span>
                      </div>
                    )}
                  </div>
                  {post.event.communityName && (
                    <Badge
                      variant="secondary"
                      className="w-fit gap-1 bg-primary/10 text-primary hover:bg-primary/15 text-xs rounded-full"
                    >
                      <Users className="w-3 h-3" />
                      {post.event.communityName}
                    </Badge>
                  )}
                </div>
              )}

              {post.mediaUrls && post.mediaUrls.length > 0 && (
                <div className={`grid grid-cols-1 gap-2 mt-2.5 ${post.mediaUrls.length > 1 ? "sm:grid-cols-2" : ""}`}>
                  {post.mediaUrls.map((url, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-label={`View post attachment ${i + 1} full screen`}
                      className="rounded-2xl overflow-hidden border border-border/40 cursor-pointer hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring text-left"
                      onClick={() => setSelectedImage(url)}
                    >
                      <img
                        src={url}
                        alt="Post attachment"
                        loading="lazy"
                        decoding="async"
                        className={`w-full block ${post.mediaUrls!.length > 1 ? "object-cover h-48 sm:h-64" : "object-contain max-h-[70vh] bg-muted"}`}
                      />
                    </button>
                  ))}
                </div>
              )}

              {post.brainId && (
                <button
                  type="button"
                  className="w-full text-left mt-2.5 p-3.5 rounded-2xl border border-border/60 bg-muted/20 hover:bg-muted/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={handleRunBrain}
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-primary/15 flex items-center justify-center text-primary shrink-0">
                      <BrainCircuit className="w-4.5 h-4.5" />
                    </div>
                    <div>
                      <h4 className="text-[14px] font-bold text-foreground leading-tight">
                        Attached Brain
                      </h4>
                      <p className="text-[12px] text-muted-foreground">
                        Interactive Decision Module
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center justify-center rounded-full border bg-secondary text-secondary-foreground border-secondary-border w-full sm:w-auto text-xs h-7 px-3.5 font-semibold shrink-0">
                    Run Brain
                  </span>
                </button>
              )}

              {/* Questions and answers already show their Circle above. */}
              {post.postType !== "question" && post.postType !== "answer" && (post.communityName || post.postType === "post") && (
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  {post.communityName &&
                    (post.communityId ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setLocation(`/circles/${encodeURIComponent(post.communityId!)}`);
                        }}
                        className="text-[13px] font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      >
                        c/{post.communityName}
                      </button>
                    ) : (
                      <span className="text-[13px] font-medium text-primary">
                        c/{post.communityName}
                      </span>
                    ))}
                  {post.postType && post.postType === "post" && (
                    <Badge
                      variant="outline"
                      className="capitalize text-[11px] h-5 px-2 rounded-full border-border/60 text-muted-foreground"
                    >
                      {post.postType}
                    </Badge>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between sm:justify-start sm:gap-4 mt-3 text-muted-foreground pt-1">
              <Button
                variant="ghost"
                size="sm"
                aria-label={upvoteActionCopy.label}
                aria-pressed={isUpvoted}
                aria-disabled={!votesEnabled || undefined}
                title={upvoteActionCopy.title}
                className={`gap-1.5 h-8 px-2.5 rounded-full transition-all duration-150 cursor-pointer active:scale-[0.92] touch-manipulation ${isUpvoted ? "text-rose-500 bg-rose-500/10" : "text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10"}`}
                onClick={() => startVote("upvote")}
              >
                <ArrowBigUp className={`w-4 h-4 ${isUpvoted ? "fill-current" : ""}`} />
              </Button>

              <Button
                variant="ghost"
                size="sm"
                aria-label={downvoteActionCopy.label}
                aria-pressed={isDownvoted}
                aria-disabled={!votesEnabled || undefined}
                title={downvoteActionCopy.title}
                className={`gap-1.5 h-8 px-2.5 rounded-full transition-all duration-150 cursor-pointer active:scale-[0.92] touch-manipulation ${isDownvoted ? "text-red-400 bg-red-400/10" : "text-muted-foreground hover:text-red-400 hover:bg-red-400/10"}`}
                onClick={() => startVote("downvote")}
              >
                <ArrowBigDown className={`w-4 h-4 ${isDownvoted ? "fill-current" : ""}`} />
              </Button>

              {/* If it is a Question post, provide direct "Answer" action button */}
              {post.postType === "question" && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Answer this question"
                  className="gap-1.5 h-8 px-3 rounded-full text-sky-600 bg-sky-500/10 hover:bg-sky-500 hover:text-white transition-all cursor-pointer text-xs font-semibold"
                  onClick={() => {
                    triggerHaptic("selection");
                    if (onAnswerQuestion) {
                      onAnswerQuestion(post);
                    } else {
                      setIsCommentsOpen(true);
                    }
                  }}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Answer</span>
                </Button>
              )}

              <Button
                variant="ghost"
                size="sm"
                aria-label={`${post.commentCount || 0} comments`}
                aria-expanded={isCommentsOpen}
                className={`gap-1.5 h-8 px-2.5 rounded-full transition-all duration-150 cursor-pointer active:scale-[0.92] touch-manipulation ${isCommentsOpen ? "text-sky-500 bg-sky-500/10" : "text-muted-foreground hover:text-sky-500 hover:bg-sky-500/10"}`}
                onClick={() => {
                  triggerHaptic("selection");
                  setIsCommentsOpen(!isCommentsOpen);
                }}
              >
                <MessageCircle className="w-4 h-4" aria-hidden />
                <span className="text-[13px] font-normal tabular-nums">
                  {post.commentCount || 0}
                </span>
              </Button>

              <Button
                variant="ghost"
                size="sm"
                aria-label={repost.reposted ? "Undo repost" : "Repost"}
                aria-pressed={repost.reposted}
                aria-disabled={!repost.available || undefined}
                disabled={repost.busy}
                onClick={() => {
                  triggerHaptic("selection");
                  void repost.toggle();
                }}
                className={`gap-1.5 h-8 px-2.5 rounded-full transition-all duration-150 cursor-pointer active:scale-[0.92] touch-manipulation ${repost.reposted ? "text-emerald-500 bg-emerald-500/10" : "text-muted-foreground hover:text-emerald-500 hover:bg-emerald-500/10"}`}
              >
                <Repeat className="w-4 h-4" aria-hidden />
                {repost.count > 0 && (
                  <span className="text-[13px] font-normal tabular-nums">{repost.count}</span>
                )}
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="More sharing options"
                    aria-haspopup="menu"
                    className="gap-1.5 h-8 px-2 rounded-full transition-all duration-150 cursor-pointer active:scale-[0.92] touch-manipulation text-muted-foreground hover:text-sky-500 hover:bg-sky-500/10"
                  >
                    <Share className="w-4 h-4" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="rounded-xl border-border/50">
                  <DropdownMenuItem
                    disabled={!UNSAFE_POST_SHARING_ENABLED || post.localOnly === true}
                    onClick={() => void handleShareAsPost()}
                  >
                    <Share className="w-4 h-4 mr-2" /> Share as post
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!UNSAFE_POST_SHARING_ENABLED || post.localOnly === true}
                    onClick={() => {
                      triggerHaptic("selection");
                      setIsShareToOpen(true);
                    }}
                  >
                    <Send className="w-4 h-4 mr-2" /> Share to…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <CommentThreadModal
              postId={post.id}
              isOpen={isCommentsOpen}
              onClose={() => setIsCommentsOpen(false)}
              postAuthorName={authorName}
              postAuthorId={post.userId}
            />
          </div>
        </div>
      </Card>

      <Dialog
        open={pendingVoteDirection !== null}
        onOpenChange={(open) => {
          if (!open) setPendingVoteDirection(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {pendingVoteDirection === "upvote" ? "Support this post" : "Challenge this post"}
            </DialogTitle>
            <DialogDescription>
              Choose the weight of your position. A position must be removed before its direction or
              tier can change.
            </DialogDescription>
          </DialogHeader>
          {weightedVote.isNeedsReview ? (
            <p role="status" className="text-sm text-muted-foreground">
              The existing vote needs reconciliation. No new vote can be submitted.
            </p>
          ) : weightedVote.state?.reaction ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Your current position is {weightedVote.state.reaction.direction} at the{" "}
                {weightedVote.state.reaction.tier} tier. Remove it before selecting another
                position.
              </p>
              <Button
                className="w-full"
                variant="outline"
                disabled={
                  !weightedVote.isAvailable || weightedVote.isFetching || weightedVote.isSubmitting
                }
                onClick={async () => {
                  try {
                    // Switching sides: keep the dialog open so the new weight
                    // can be chosen right away.
                    const switching =
                      pendingVoteDirection !== weightedVote.state?.reaction?.direction;
                    await weightedVote.submit({ direction: null, tier: null });
                    if (!switching) setPendingVoteDirection(null);
                  } catch {
                    // The hook reports the server-confirmed failure.
                  }
                }}
              >
                {weightedVote.isSubmitting ? "Removing…" : "Remove current position"}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {POST_TIERS.map(({ tier, label, description, shown }) => (
                <Button
                  key={tier}
                  className="w-full h-auto justify-between py-3"
                  variant="outline"
                  disabled={!votesEnabled || weightedVote.isSubmitting}
                  onClick={async (e) => {
                    if (!pendingVoteDirection) return;
                    const activating = pendingVoteDirection;
                    const { clientX, clientY } = e;
                    try {
                      await weightedVote.submit({
                        direction: pendingVoteDirection,
                        tier: tier as WeightedVoteTier,
                      });
                      if (activating === "upvote") {
                        void applyVoteReward(clientX, clientY);
                      } else {
                        triggerHaptic("light");
                      }
                      setPendingVoteDirection(null);
                      // Join the discussion: the server puts people who voted
                      // the other way near the top, without saying who they are.
                      setIsCommentsOpen(true);
                    } catch {
                      // The hook reports the server-confirmed failure.
                    }
                  }}
                >
                  <span className="flex flex-col items-start">
                    <span className="font-semibold">{label}</span>
                    <span className="text-xs text-muted-foreground">{description}</span>
                  </span>
                  <span className="text-xs text-muted-foreground" aria-label={`weight ${shown}`}>{shown}</span>
                </Button>
              ))}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            {weightedVote.isLoading ? "Checking your current position…" : ""}
            {!weightedVote.isAvailable && !weightedVote.isLoading
              ? "Weighted voting is not enabled for this deployment."
              : ""}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedImage} onOpenChange={(open) => !open && setSelectedImage(null)}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden bg-transparent border-none shadow-none flex justify-center items-center">
          {selectedImage && (
            <img
              src={selectedImage}
              alt="Full screen preview"
              className="max-h-[90vh] max-w-full rounded-md object-contain"
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Task 4b: "Share to" picker — circle/community OR direct follower */}
      <Dialog open={isShareToOpen} onOpenChange={setIsShareToOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Share to…</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <p className="text-sm font-semibold text-muted-foreground mb-2">Send to a Circle</p>
              {communities.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">
                  No Circles yet. Create one from the Circles page.
                </p>
              ) : (
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {communities.map((c) => (
                    <Button
                      key={c.id}
                      variant="outline"
                      className="w-full justify-start gap-2 h-10"
                      onClick={() => void handleShareToCircle(c.id, c.name)}
                    >
                      <Users className="w-4 h-4" /> {c.name}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            <div className="border-t border-border/50 pt-4">
              <p className="text-sm font-semibold text-muted-foreground mb-2">Send to a follower</p>
              <div className="flex gap-2">
                <Input
                  placeholder="username"
                  value={shareToRecipient}
                  onChange={(e) => setShareToRecipient(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleShareToFollower();
                    }
                  }}
                />
                <Button onClick={() => void handleShareToFollower()}>Send</Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={isShareModalOpen} onOpenChange={setIsShareModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="flex items-center justify-between w-full pr-8">
              <DialogTitle>Share Post</DialogTitle>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Open share link"
                  className="w-8 h-8 rounded-full"
                  onClick={() => void handleSharePost()}
                >
                  <ExternalLink className="w-4 h-4" />
                </Button>
              </div>
            </div>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-2 pt-4">
            <Button
              variant="outline"
              className="justify-start gap-3 h-12"
              onClick={() => {
                void handleCopyPostLink("Post link copied so you can share it as your own post.");
                setIsShareModalOpen(false);
              }}
            >
              <Share className="w-4 h-4" /> Share as your post
            </Button>
            <Button
              variant="outline"
              className="justify-start gap-3 h-12"
              onClick={() => {
                void handleCopyPostLink("Post link copied for sharing.");
                setIsShareModalOpen(false);
              }}
            >
              <BrainCircuit className="w-4 h-4" /> Share to Circles
            </Button>
            <Button
              variant="outline"
              className="justify-start gap-3 h-12"
              onClick={() => {
                void handleCopyPostLink("Post link copied for sending to follows.");
                setIsShareModalOpen(false);
              }}
            >
              <MessageCircle className="w-4 h-4" /> Send to follows
            </Button>

            <div className="relative py-4">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">Or share via</span>
              </div>
            </div>

            <div className="flex gap-2 justify-center">
              <Button
                variant="outline"
                size="icon"
                aria-label="Copy post link"
                className="rounded-full w-12 h-12"
                onClick={() => void handleCopyPostLink()}
              >
                <LinkIcon className="w-5 h-5" />
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={isSaveModalOpen} onOpenChange={setIsSaveModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Pin to Board</DialogTitle>
            <DialogDescription>Organize your pinned posts into boards.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <p className="text-sm font-medium">Create New Board</p>
              <div className="flex gap-2">
                <Input
                  placeholder="e.g. React Patterns, Architecture..."
                  value={newBoardName}
                  onChange={(e) => setNewBoardName(e.target.value)}
                />
                <Button onClick={() => handlePinToBoard()} disabled={!newBoardName.trim()}>
                  Pin
                </Button>
              </div>
            </div>

            <div className="relative py-2">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">Existing Boards</span>
              </div>
            </div>

            <div className="space-y-2 max-h-[200px] overflow-y-auto pr-2">
              {boards.map((board) => (
                <Button
                  key={board.id}
                  variant="outline"
                  className="w-full justify-between"
                  onClick={() => handlePinToBoard(board.id)}
                >
                  <span className="flex items-center gap-2">
                    <Bookmark className="w-4 h-4" /> {board.name}
                  </span>
                  <span className="text-xs text-muted-foreground">Select</span>
                </Button>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {isBrainOpen && (
        <Suspense fallback={null}>
          <BrainChatRuntime
            brain={activeBrain}
            isOpen={isBrainOpen}
            onClose={() => {
              setIsBrainOpen(false);
              setActiveBrain(null);
            }}
          />
        </Suspense>
      )}

      <Dialog
        open={isDeleteDialogOpen}
        onOpenChange={(open) => {
          if (!isDeletingPost) setIsDeleteDialogOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>Delete this post?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This removes the post from this device. This action cannot be undone.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isDeletingPost}
              onClick={() => setIsDeleteDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isDeletingPost}
              onClick={() => void handleConfirmDeleteLocalPost()}
            >
              {isDeletingPost ? "Deleting…" : "Delete post"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
