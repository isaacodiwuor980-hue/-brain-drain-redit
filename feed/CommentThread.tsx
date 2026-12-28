import { useState, useMemo, useCallback } from "react";
import { useLocation } from "wouter";
import { useComments, CommentWithChildren } from "@/hooks/use-comments";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  MessageCircle,
  MoreHorizontal,
  Copy,
  Lock,
  Pin,
  PinOff,
  ChevronDown,
  ChevronUp,
  Shield,
  Pencil,
  Trash2,
  RotateCcw,
  ArrowDownUp,
  ArrowBigUp,
  ArrowBigDown,
  Link as LinkIcon,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDistanceToNow } from "date-fns";
import { triggerHaptic } from "@/lib/device";
import { Comment, TaggedPersonRef } from "@/lib/types";
import { useAuth } from "@/components/auth/AuthContext";
import { displayNameOr, userIdOr } from "@/lib/user-data";
import { visibleCommentsWhilePrivacyUnverified } from "@/lib/confidential-comment-safety";
import {
  cleanUsernameHandle,
  resolveMentionsForContent,
} from "@/lib/tagging";

function appendMentionUnique(list: TaggedPersonRef[], person: TaggedPersonRef): TaggedPersonRef[] {
  const handle = cleanUsernameHandle(person.username).toLowerCase();
  if (!handle) return list;
  if (list.some((existing) => cleanUsernameHandle(existing.username).toLowerCase() === handle)) {
    return list;
  }
  return [...list, person];
}
import { MentionTagTextarea } from "./MentionTagTextarea";
import { TaggedText } from "./TaggedText";

interface CommentThreadProps {
  postId: string;
  postAuthorId?: string;
  currentUserId?: string;
}

type SortMode = "newest" | "qa";

function CommentVoteControls() {
  const unavailableTitle =
    "Binary comment voting is unavailable until the server-side vote and snapshot contract is implemented.";

  return (
    <div
      className="flex items-center gap-0.5 rounded-full bg-muted/30 py-0.5 px-0.5"
      aria-label="Comment voting"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 w-6 p-0 rounded-full text-muted-foreground opacity-50"
        aria-label="Upvote comment (unavailable)"
        title={unavailableTitle}
        disabled
      >
        <ArrowBigUp className="w-3.5 h-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 w-6 p-0 rounded-full text-muted-foreground opacity-50"
        aria-label="Downvote comment (unavailable)"
        title={unavailableTitle}
        disabled
      >
        <ArrowBigDown className="w-3.5 h-3.5" />
      </Button>
    </div>
  );
}

interface CommentNodeProps {
  node: CommentWithChildren;
  depth?: number;
  replyToId: string | null;
  editingId: string | null;
  editDraft: string;
  inlineContent: string;
  isSubmitting: boolean;
  mutatingId: string | null;
  isConfidentialReply: boolean;
  collapsed: Record<string, boolean>;
  onToggleCollapse: (id: string, currentlyCollapsed: boolean) => void;
  onExpandCollapsed: (id: string) => void;
  onToggleReply: (node: CommentWithChildren) => void;
  onCancelReply: () => void;
  onInlineContentChange: (value: string) => void;
  onEditDraftChange: (value: string) => void;
  onStartEdit: (node: CommentWithChildren) => void;
  onCancelEdit: () => void;
  onSaveEdit: (node: CommentWithChildren) => Promise<void>;
  onSubmitReply: (e: React.FormEvent, parentId: string | null, body?: string) => Promise<void>;
  onPin: (node: CommentWithChildren) => Promise<void>;
  onDelete: (node: CommentWithChildren) => Promise<void>;
  onRestore: (node: CommentWithChildren) => Promise<void>;
  canPin: (node: CommentWithChildren) => boolean;
  canEditOrDelete: (node: CommentWithChildren) => boolean;
  onCopySuccess: () => void;
  onCopyError: () => void;
  extraPeople: TaggedPersonRef[];
  onInlineSelectMention: (person: TaggedPersonRef) => void;
  onNavigateProfile: (person: TaggedPersonRef) => void;
}

const COLLAPSE_DEPTH = 3;

function CommentNode({
  node,
  depth = 0,
  replyToId,
  editingId,
  editDraft,
  inlineContent,
  isSubmitting,
  mutatingId,
  isConfidentialReply,
  collapsed,
  onToggleCollapse,
  onExpandCollapsed,
  onToggleReply,
  onCancelReply,
  onInlineContentChange,
  onEditDraftChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onSubmitReply,
  onPin,
  onDelete,
  onRestore,
  canPin,
  canEditOrDelete,
  onCopySuccess,
  onCopyError,
  extraPeople,
  onInlineSelectMention,
  onNavigateProfile,
}: CommentNodeProps) {
  const isReplying = replyToId === node.id;
  const isEditing = editingId === node.id;
  const isCollapsed = collapsed[node.id];
  const shouldAutoCollapse = depth >= COLLAPSE_DEPTH;
  const showAsCollapsed = Boolean(isCollapsed || (shouldAutoCollapse && !(node.id in collapsed)));
  const paddingLeft = Math.min(depth, COLLAPSE_DEPTH) * 1.5;

  if (node.isDeleted) {
    return (
      <div className="flex items-center gap-3 mt-2 py-1.5 px-2 text-[13px] text-muted-foreground/80 italic" style={{ paddingLeft: `${paddingLeft}rem` }}>
        <Avatar className="w-7 h-7 grayscale opacity-50 shrink-0"><AvatarFallback className="text-[10px] bg-muted">··</AvatarFallback></Avatar>
        <span className="flex-1">Reply deleted by author.</span>
        {canEditOrDelete(node) && (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-[12px] rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/50" disabled={mutatingId !== null} aria-busy={mutatingId === node.id} onClick={() => void onRestore(node)}>
            <RotateCcw className="w-3 h-3 mr-1" /> {mutatingId === node.id ? "Working…" : "Restore"}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col mt-2 group" style={{ paddingLeft: `${paddingLeft}rem` }}>
      <div className="flex gap-3 relative rounded-lg">
        <div className="flex flex-col items-center shrink-0">
          <Avatar className="w-8 h-8 border z-10 bg-background">
            <AvatarFallback className="text-[12px] bg-muted font-medium">
              {(node.authorName || "?").substring(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          {node.children.length > 0 && (
            <button
              type="button"
              onClick={() => onToggleCollapse(node.id, showAsCollapsed)}
              aria-label={showAsCollapsed ? "Expand replies" : "Collapse replies"}
              className="w-[2px] grow mt-2 mb-[-8px] rounded-full bg-border/40 hover:bg-primary/40 transition-colors cursor-pointer"
            />
          )}
        </div>
        <div className="flex-1 pb-2 min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-semibold text-[14px] hover:underline cursor-pointer truncate">{node.authorName}</span>
            {node.isOrphanedReply && (
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground">
                Reply to an earlier comment
              </span>
            )}
            {node.deliveryState === "shared" ? (
              <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[9px] font-semibold text-primary">Shared</span>
            ) : (
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground">Device only</span>
            )}
            <span className="text-[12px] text-muted-foreground ml-2 shrink-0">
              {formatDistanceToNow(node.createdAt, { addSuffix: true }).replace('about ', '').replace(' minutes', 'm').replace(' hours', 'h').replace(' days', 'd')}
              {node.editedAt && <span className="italic text-[10px] ml-1">· edited</span>}
            </span>
          </div>

          {node.isPinned && (
            <div className="inline-flex items-center gap-1 mt-0.5 px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-semibold">
              <Pin className="w-2.5 h-2.5" /> Pinned
            </div>
          )}
          {node.isConfidential && (
            <div className="inline-flex items-center gap-1 mt-0.5 ml-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] font-semibold">
              <Lock className="w-2.5 h-2.5" /> Confidential
            </div>
          )}
          {(node.sourceLinks ?? 0) > 0 && (
            <div className="inline-flex items-center gap-1 mt-0.5 ml-1 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-500 text-[10px] font-semibold">
              <LinkIcon className="w-2.5 h-2.5" /> {node.sourceLinks} source{(node.sourceLinks ?? 0) > 1 ? "s" : ""}
            </div>
          )}

          {isEditing ? (
            <div className="mt-1.5 space-y-2">
              <MentionTagTextarea
                value={editDraft}
                onChangeValue={onEditDraftChange}
                extraPeople={extraPeople}
                className="min-h-[50px] text-[14px] resize-none py-2 px-3 bg-transparent border border-border/50 rounded-xl"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" className="rounded-full text-xs" onClick={onCancelEdit}>Cancel</Button>
                <Button type="button" size="sm" className="rounded-full px-4 font-semibold" onClick={() => void onSaveEdit(node)} disabled={!editDraft.trim() || isSubmitting} aria-busy={isSubmitting}>{isSubmitting ? "Saving…" : "Save"}</Button>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="text-[14px] whitespace-pre-wrap mt-0.5 leading-relaxed text-foreground/90 break-words">
                <TaggedText text={node.content || ""} mentions={node.mentions} />
              </p>
              {node.mentions && node.mentions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                  <span>with</span>
                  {node.mentions.map((person, index) => (
                    <span key={person.username} className="inline-flex items-center">
                      {index > 0 && <span className="mr-1">,</span>}
                      <button
                        type="button"
                        onClick={() => onNavigateProfile(person)}
                        className="font-semibold text-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      >
                        {person.displayName !== person.username
                          ? person.displayName
                          : `@${person.username}`}
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-1.5 pb-0.5 -ml-2 gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Vote controls omit visible totals; this is not an API privacy boundary. */}
              <CommentVoteControls />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={isReplying ? `Cancel reply to ${node.authorName}` : `Reply to ${node.authorName}`}
                aria-expanded={isReplying}
                className="h-7 px-2.5 text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-full active:scale-90"
                onClick={() => onToggleReply(node)}
              >
                <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
              </Button>
              {canPin(node) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={`h-7 px-2.5 rounded-full active:scale-90 ${node.isPinned ? "text-primary bg-primary/10 hover:bg-primary/20" : "text-muted-foreground hover:text-primary hover:bg-primary/10"}`}
                  onClick={() => void onPin(node)}
                  aria-label={node.isPinned ? "Unpin" : "Pin"}
                >
                  {node.isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                </Button>
              )}
              {node.children.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2.5 gap-1 text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-full active:scale-90 text-[12px] font-medium"
                  onClick={() => onToggleCollapse(node.id, showAsCollapsed)}
                  aria-expanded={!showAsCollapsed}
                >
                  {showAsCollapsed ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
                  <span className="tabular-nums">{node.children.length}</span>
                </Button>
              )}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="h-7 w-7 rounded-full p-0" aria-label="More actions"><MoreHorizontal className="w-3.5 h-3.5" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => {
                  void (async () => {
                    try {
                      await navigator.clipboard.writeText(node.content || "");
                      triggerHaptic("success");
                      onCopySuccess();
                    } catch {
                      onCopyError();
                    }
                  })();
                }}>
                  <Copy className="w-3.5 h-3.5 mr-2" /> Copy
                </DropdownMenuItem>
                {canPin(node) && (
                  <DropdownMenuItem onClick={() => void onPin(node)}>
                    {node.isPinned ? <PinOff className="w-3.5 h-3.5 mr-2" /> : <Pin className="w-3.5 h-3.5 mr-2" />}
                    {node.isPinned ? "Unpin" : "Pin as definitive"}
                  </DropdownMenuItem>
                )}
                {canEditOrDelete(node) && !node.isDeleted && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => onStartEdit(node)}><Pencil className="w-3.5 h-3.5 mr-2" /> Edit</DropdownMenuItem>
                    <DropdownMenuItem disabled={mutatingId !== null} className="text-destructive focus:text-destructive" onClick={() => void onDelete(node)}><Trash2 className="w-3.5 h-3.5 mr-2" /> Delete</DropdownMenuItem>
                  </>
                )}
                {canEditOrDelete(node) && node.isDeleted && (
                  <DropdownMenuItem disabled={mutatingId !== null} onClick={() => void onRestore(node)}><RotateCcw className="w-3.5 h-3.5 mr-2" /> Restore</DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {isReplying && (
            <form onSubmit={(e) => void onSubmitReply(e, node.id, inlineContent)} className="mt-2 mb-1 flex flex-col gap-2">
              <div className="flex gap-2 items-start">
                <Avatar className="w-6 h-6 shrink-0 mt-1 border"><AvatarFallback className="text-[9px] bg-muted">ME</AvatarFallback></Avatar>
                <div className="flex-1 flex flex-col gap-2">
                  <MentionTagTextarea
                    value={inlineContent}
                    onChangeValue={onInlineContentChange}
                    onMentionSelected={onInlineSelectMention}
                    extraPeople={extraPeople}
                    placeholder="Reply..."
                    className="min-h-[50px] text-[14px] resize-none py-2 px-3 bg-transparent border border-border/50 rounded-xl"
                    autoFocus
                  />
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <button type="button" disabled title="Confidential replies are unavailable" className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all active:scale-95 ${isConfidentialReply ? "bg-amber-500/15 text-amber-600 border border-amber-500/40" : "text-muted-foreground hover:text-foreground hover:bg-muted/50 border border-transparent"}`}>
                      {isConfidentialReply ? <Lock className="w-3 h-3" /> : <Shield className="w-3 h-3" />} {isConfidentialReply ? "Confidential" : "Public"}
                    </button>
                    <div className="flex gap-2">
                      <Button type="button" variant="ghost" size="sm" className="rounded-full text-xs" onClick={onCancelReply}>Cancel</Button>
                      <Button type="submit" size="sm" className="rounded-full px-4 font-semibold" disabled={!inlineContent.trim() || isSubmitting} aria-busy={isSubmitting}>{isSubmitting ? "Posting…" : "Post"}</Button>
                    </div>
                  </div>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>

      {node.children.length > 0 && !showAsCollapsed && (
        <div className="flex flex-col">
          {node.children.map((child) => (
            <CommentNode
              key={child.id}
              node={child}
              depth={depth + 1}
              replyToId={replyToId}
              editingId={editingId}
              editDraft={editDraft}
              inlineContent={inlineContent}
              isSubmitting={isSubmitting}
              mutatingId={mutatingId}
              isConfidentialReply={isConfidentialReply}
              collapsed={collapsed}
              onToggleCollapse={onToggleCollapse}
              onExpandCollapsed={onExpandCollapsed}
              onToggleReply={onToggleReply}
              onCancelReply={onCancelReply}
              onInlineContentChange={onInlineContentChange}
              onEditDraftChange={onEditDraftChange}
              onStartEdit={onStartEdit}
              onCancelEdit={onCancelEdit}
              onSaveEdit={onSaveEdit}
              onSubmitReply={onSubmitReply}
              onPin={onPin}
              onDelete={onDelete}
              onRestore={onRestore}
              canPin={canPin}
              canEditOrDelete={canEditOrDelete}
              onCopySuccess={onCopySuccess}
              onCopyError={onCopyError}
              extraPeople={extraPeople}
              onInlineSelectMention={onInlineSelectMention}
              onNavigateProfile={onNavigateProfile}
            />
          ))}
        </div>
      )}
      {node.children.length > 0 && showAsCollapsed && (
        <button type="button" onClick={() => onExpandCollapsed(node.id)}
          className="self-start ml-10 mt-1 mb-1 text-[12px] font-semibold text-primary hover:underline cursor-pointer">
          Show {node.children.length} {node.children.length === 1 ? "reply" : "replies"} →
        </button>
      )}
    </div>
  );
}

/**
 * CommentThread — one familiar nested discussion tree.
 *
 * Comments and replies use binary up/down voting by product contract; they
 * never receive Mouth/Lunch/House/Life tiers. The controls remain disabled
 * until server-side binary vote storage, authorization and immutable cohort
 * snapshot handling are complete. Reception is not truth, expertise, abuse
 * or factual accuracy.
 *
 * The thread retains its existing nested structure and pin/edit/delete/restore
 * mechanics.
 */
export function CommentThread({
  postId,
  postAuthorId,
  currentUserId: currentUserIdProp,
}: CommentThreadProps) {
  // Phase 2: real user identity. Falls back to "me" for guest mode.
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const currentUserId = currentUserIdProp ?? userIdOr(user);
  const currentDisplayName = displayNameOr(user);

  const {
    comments,
    isLoadingComments,
    isCommentsError,
    refetchComments,
    hasMoreComments,
    isLoadingMoreComments,
    loadMoreComments,
    buildCommentTree,
    addComment,
    pinReply,
    editComment,
    deleteComment,
  } = useComments(postId);

  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [content, setContent] = useState("");          // top-level reply
  const [inlineContent, setInlineContent] = useState(""); // inline reply (A.7 fix — separate state)
  // Submit guard — prevents duplicate comments on rapid Enter pressing.
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Re-entrancy guard for destructive comment actions (delete/restore).
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [isConfidentialReply, setIsConfidentialReply] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>("newest");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [topMentions, setTopMentions] = useState<TaggedPersonRef[]>([]);
  const [inlineMentions, setInlineMentions] = useState<TaggedPersonRef[]>([]);
  const { toast } = useToast();

  // BUG FIX: the early return for isLoadingComments MUST come AFTER all
  // hooks, not before the useMemo below. Previously this returned early
  // BEFORE the useMemo, which meant the component called a different
  // number of hooks when isLoadingComments flipped from true→false →
  // React error #310 ("Rendered more hooks than during the previous
  // render"). Now the useMemo is always called; the early return just
  // changes what gets rendered.

  // Shared local records cannot prove current-account access. Keep stored
  // confidential replies intact but do not display them, even to the author.
  const visibleComments: Comment[] = useMemo(
    () => visibleCommentsWhilePrivacyUnverified(comments),
    [comments],
  );

  const threadParticipants = useMemo<TaggedPersonRef[]>(() => {
    const out: TaggedPersonRef[] = [];
    const seen = new Set<string>();
    for (const c of visibleComments) {
      const handle = cleanUsernameHandle(c.authorName || "");
      if (!handle || seen.has(handle)) continue;
      seen.add(handle);
      out.push({
        id: c.authorId,
        username: handle,
        displayName: c.authorName || `@${handle}`,
      });
    }
    return out;
  }, [visibleComments]);

  const handleSelectTopMention = useCallback((person: TaggedPersonRef) => {
    setTopMentions((prev) => appendMentionUnique(prev, person));
  }, []);

  const handleSelectInlineMention = useCallback((person: TaggedPersonRef) => {
    setInlineMentions((prev) => appendMentionUnique(prev, person));
  }, []);

  const handleNavigateMentionProfile = useCallback(
    (person: TaggedPersonRef) => {
      setLocation(
        person.id
          ? `/profile?userId=${encodeURIComponent(person.id)}`
          : `/search?q=${encodeURIComponent(`@${person.username}`)}`,
      );
    },
    [setLocation],
  );

  // Build ONE tree (rivers removed). buildCommentTree is pure, so depend only
  // on visibleComments rather than a fresh hook wrapper reference.
  const tree = useMemo(
    () => buildCommentTree(visibleComments),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleComments],
  );

  // Root-level sort (gravity default). Children keep their
  // buildCommentTree order (pinned-first, newest).
  const sortedRoots = useMemo(() => {
    const sorted = [...tree];
    if (sortMode === "qa") {
      // Q&A = threads with more answers float up.
      sorted.sort((a, b) => b.children.length - a.children.length);
    } else {
      sorted.sort((a, b) => b.createdAt - a.createdAt);
    }
    return sorted;
  }, [tree, sortMode]);

  // Now safe to early-return — all hooks above have been called.
  if (isLoadingComments) {
    return <div className="p-4 text-sm text-muted-foreground text-center">Loading replies...</div>;
  }

  const handleSubmit = async (e: React.FormEvent, parentId: string | null, body?: string) => {
    e.preventDefault();
    // Submit guard — prevents duplicate comments on rapid Enter pressing.
    if (isSubmitting) return;
    const text = (body ?? content).trim(); // use inlineContent if passed, else top-level content
    if (!text) return;

    setIsSubmitting(true);
    triggerHaptic("success");
    const isInline = body !== undefined;
    const resolvedMentions = resolveMentionsForContent(
      text,
      isInline ? inlineMentions : topMentions,
      threadParticipants,
    );
    try {
      await addComment({
        postId,
        parentId,
        content: text,
        authorName: currentDisplayName,
        isConfidential: isConfidentialReply,
        mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
      });
      // Clear the right state — top-level or inline (A.7 fix).
      if (isInline) {
        setInlineContent("");
        setInlineMentions([]);
      } else {
        setContent("");
        setTopMentions([]);
      }
      setReplyToId(null);
      setIsConfidentialReply(false);
    } catch (error) {
      toast({
        title: "Couldn't post comment",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePin = async (node: CommentWithChildren) => {
    try {
      await pinReply({ id: node.id, postId, parentId: node.parentId });
      toast({
        title: node.isPinned ? "Reply unpinned" : "Reply pinned",
        description: node.isPinned ? "No longer anchored." : "Anchored to the top of the thread.",
      });
    } catch (error) {
      toast({ title: "Couldn't pin reply", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  const startEdit = (node: CommentWithChildren) => {
    setEditingId(node.id);
    setEditDraft(node.content || "");
    setReplyToId(null);
    triggerHaptic("selection");
  };
  const cancelEdit = () => { setEditingId(null); setEditDraft(""); };
  const saveEdit = async (node: CommentWithChildren) => {
    if (isSubmitting) return;
    if (!editDraft.trim()) { toast({ title: "Reply can't be empty", variant: "destructive" }); return; }
    setIsSubmitting(true);
    try {
      await editComment({ id: node.id, postId, content: editDraft.trim() });
      setEditingId(null); setEditDraft("");
      toast({ title: "Reply updated" });
    } catch (error) {
      toast({ title: "Couldn't save edit", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (node: CommentWithChildren) => {
    if (mutatingId) return;
    setMutatingId(node.id);
    try {
      await deleteComment({ id: node.id, postId, restore: false });
      toast({ title: "Reply hidden", description: "The reply and its thread are hidden here. Recovery is not yet available." });
    } catch (error) {
      toast({ title: "Couldn't delete reply", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setMutatingId(null);
    }
  };
  const handleRestore = async (node: CommentWithChildren) => {
    if (mutatingId) return;
    setMutatingId(node.id);
    try {
      await deleteComment({ id: node.id, postId, restore: true });
      toast({ title: "Reply restored" });
    } catch (error) {
      toast({ title: "Couldn't restore", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setMutatingId(null);
    }
  };

  const canPin = (node: CommentWithChildren) =>
    (node.deliveryState === "shared" ? node.isPostAuthor === true : postAuthorId === currentUserId) &&
    node.parentId !== null && !node.isOptimistic && !node.isFossilized;

  const canEditOrDelete = (node: CommentWithChildren) =>
    !node.isOptimistic && !node.isFossilized &&
    (node.deliveryState === "shared"
      ? node.isOwn === true
      : node.authorId === currentUserId || (!node.authorId && node.authorName === currentDisplayName));

  const handleToggleCollapse = (id: string, currentlyCollapsed: boolean) => {
    setCollapsed((prev) => ({ ...prev, [id]: !currentlyCollapsed }));
  };

  const handleExpandCollapsed = (id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: false }));
  };

  const handleToggleReply = (node: CommentWithChildren) => {
    triggerHaptic("selection");
    const nextReplyId = replyToId === node.id ? null : node.id;
    setReplyToId(nextReplyId);
    setInlineContent("");
    setInlineMentions([]);
    setIsConfidentialReply(false);
    if (editingId === node.id) cancelEdit();
  };

  const handleCancelReply = () => {
    setReplyToId(null);
    setIsConfidentialReply(false);
    setInlineContent("");
    setInlineMentions([]);
  };

  // ── Render ─────────────────────────────────────────────────────

  return (
    <div className="pt-4">
      <p className="text-xs text-muted-foreground mb-2">Confidential replies are unavailable. Existing confidential replies remain stored but are hidden here.</p>
      <p role="status" className="text-xs text-muted-foreground mb-3">Replies marked “Device only” are visible only on this device. Shared replies are stored on the server when the shared-comments service is enabled.</p>
      {/* Sort only by data currently available to the comment reader. Vote-based
          aggregate sorts return only when the server exposes a reviewed aggregate. */}
      {visibleComments.length > 1 && (
        <div className="flex items-center justify-end mb-2">
          <div className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
            <ArrowDownUp className="w-3.5 h-3.5" />
            <span className="font-medium">Sort:</span>
            <button type="button" onClick={() => setSortMode("newest")} className={`px-2 py-0.5 rounded-full font-semibold transition-colors ${sortMode === "newest" ? "bg-foreground/10 text-foreground" : "hover:bg-muted/50 hover:text-foreground"}`}>Newest</button>
            <button type="button" onClick={() => setSortMode("qa")} className={`px-2 py-0.5 rounded-full font-semibold transition-colors ${sortMode === "qa" ? "bg-foreground/10 text-foreground" : "hover:bg-muted/50 hover:text-foreground"}`}>Q&A</button>
          </div>
        </div>
      )}

      {/* Top-level composer — always visible (the rivers' structural
          gatekeeping is gone; no stream pick required to speak). */}
      <form onSubmit={(e) => handleSubmit(e, null)} className="mb-4 border border-border/50 rounded-xl p-3 bg-background/50">
        <div className="flex gap-2 items-start">
          <Avatar className="w-7 h-7 shrink-0 border"><AvatarFallback className="text-[10px] bg-muted">ME</AvatarFallback></Avatar>
          <div className="flex-1 flex flex-col gap-2">
            <MentionTagTextarea
              value={content}
              onChangeValue={setContent}
              onMentionSelected={handleSelectTopMention}
              extraPeople={threadParticipants}
              placeholder="Add a comment... (@mention people or #tag)"
              className="min-h-[50px] text-[14px] resize-none py-2 px-3 bg-transparent border border-border/50 rounded-xl"
            />
            <div className="flex justify-between items-center flex-wrap gap-2">
              <button type="button" disabled title="Confidential replies are unavailable" className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all active:scale-95 ${isConfidentialReply ? "bg-amber-500/15 text-amber-600 border border-amber-500/40" : "text-muted-foreground hover:text-foreground hover:bg-muted/50 border border-transparent"}`}>
                {isConfidentialReply ? <Lock className="w-3 h-3" /> : <Shield className="w-3 h-3" />} {isConfidentialReply ? "Confidential" : "Public"}
              </button>
              <Button type="submit" size="sm" className="rounded-full px-4 font-semibold" disabled={!content.trim() || isSubmitting} aria-busy={isSubmitting}>{isSubmitting ? "Posting…" : "Post"}</Button>
            </div>
          </div>
        </div>
      </form>

      {isCommentsError && (
        <div
          role="alert"
          className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          <span>Comments couldn’t be loaded. Check your connection and try again.</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void refetchComments()}>
            Retry
          </Button>
        </div>
      )}

      {/* Unified thread — roots sorted per sortMode, children keep their
          buildCommentTree order (pinned-first, newest). */}
      {tree.length === 0 && !isCommentsError ? (
        <p className="text-[13px] text-muted-foreground/60 text-center py-6 italic">
          No replies yet — start the thread.
        </p>
      ) : (
        <div className="space-y-1">
          {sortedRoots.map((node) => (
            <CommentNode
              key={node.id}
              node={node}
              replyToId={replyToId}
              editingId={editingId}
              editDraft={editDraft}
              inlineContent={inlineContent}
              isSubmitting={isSubmitting}
              mutatingId={mutatingId}
              isConfidentialReply={isConfidentialReply}
              collapsed={collapsed}
              onToggleCollapse={handleToggleCollapse}
              onExpandCollapsed={handleExpandCollapsed}
              onToggleReply={handleToggleReply}
              onCancelReply={handleCancelReply}
              onInlineContentChange={setInlineContent}
              onEditDraftChange={setEditDraft}
              onStartEdit={startEdit}
              onCancelEdit={cancelEdit}
              onSaveEdit={saveEdit}
              onSubmitReply={handleSubmit}
              onPin={handlePin}
              onDelete={handleDelete}
              onRestore={handleRestore}
              canPin={canPin}
              canEditOrDelete={canEditOrDelete}
              onCopySuccess={() => toast({ title: "Copied" })}
              onCopyError={() => toast({ title: "Couldn't copy", variant: "destructive" })}
              extraPeople={threadParticipants}
              onInlineSelectMention={handleSelectInlineMention}
              onNavigateProfile={handleNavigateMentionProfile}
            />
          ))}
        </div>
      )}

      {hasMoreComments && (
        <div className="flex justify-center py-3">
          <Button
            variant="ghost"
            size="sm"
            className="rounded-full text-xs"
            disabled={isLoadingMoreComments}
            onClick={() => {
              void loadMoreComments().catch(() => {
                toast({
                  title: "Older comments could not be loaded",
                  description: "Check your connection and retry.",
                  variant: "destructive",
                });
              });
            }}
          >
            {isLoadingMoreComments ? "Loading older comments…" : "Load older comments"}
          </Button>
        </div>
      )}
    </div>
  );
}
