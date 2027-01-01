import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Story, StoryAttachment } from "@/lib/types";
import {
  hasStoryPayload,
  safeStoryLink,
  STORY_ATTACHMENT_LIMIT,
  storyFileKind,
  storyPublicationType,
  STORY_TEXT_LIMIT,
} from "@/lib/story-attachments";
import { useToast } from "@/hooks/use-toast";
import { StorySafeText } from "./StorySafeText";
import { useStories } from "@/hooks/use-stories";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { triggerHaptic } from "@/lib/device";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Plus, Play, BrainCircuit, Film, ImageOff, Trash2, X, Paperclip, Type, Image as ImageIcon, Link as LinkIcon } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { resolveMediaUrl, findStoryVideo, findStoryImage, clampStoryVideoDuration } from "@/lib/media";
import { useAuth } from "@/components/auth/AuthContext";
import { RuntimeEngine } from "@/RuntimeEngine";
import { useDatabase } from "@/hooks/use-database";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * SmartMedia — resilient <img>/<video> used by the tray preview cards.
 *
 * Mobile autoplay fix (the "media fails / won't play on other phones" bug):
 * - The video element carries `muted` + `playsInline` + `loop` AND sets
 *   `el.muted = true` imperatively in the ref callback. React applies the
 *   `muted` prop as a DOM property, not an attribute — iOS Safari checks
 *   the ATTRIBUTE when deciding whether silent autoplay is allowed, so
 *   without the imperative set the preview silently refuses to play on
 *   iPhones (and Chrome Android in low-power mode).
 * - `onCanPlay` retries `.play()` and swallows the rejection: browsers in
 *   data-saver mode simply keep the poster/first frame instead of erroring.
 * - No `crossOrigin` on either tag — see lib/media.ts for why blanket
 *   crossOrigin would BREAK media from non-CORS hosts (the opposite of the
 *   fix we want). `referrerPolicy="no-referrer"` avoids hotlink-protection
 *   403s when the app runs inside the preview iframe.
 * - Any load failure falls back to a graceful gradient tile — never a
 *   broken-image icon on external mobile browsers.
 */
function SmartMedia({ src, alt, isVideo, poster, eager = false }: {
  src: string;
  alt: string;
  isVideo: boolean;
  poster?: string;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-1 bg-gradient-to-br from-muted to-accent/40 text-muted-foreground">
        {isVideo ? <Film className="w-5 h-5" /> : <ImageOff className="w-5 h-5" />}
        <span className="text-[10px] font-medium px-2 text-center">Couldn't load media</span>
      </div>
    );
  }

  if (isVideo) {
    return (
      <video
        src={src}
        poster={poster}
        muted
        loop
        autoPlay
        playsInline
        preload="metadata"
        disablePictureInPicture
        aria-label={alt}
        className="w-full h-full object-cover"
        ref={(el) => { if (el) el.muted = true; }}
        onCanPlay={(e) => { e.currentTarget.play().catch(() => { /* autoplay blocked → poster frame is fine */ }); }}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      referrerPolicy="no-referrer"
      className="w-full h-full object-cover"
      onError={() => setFailed(true)}
    />
  );
}

export function StoriesBar() {
  const { user } = useAuth();
  const { stories, isLoading, storiesError, isShared, markAsViewed, addStory, deleteStory } = useStories(user?.id);
  const { toast } = useToast();
  const { brains } = useDatabase();
  const [confirmDeleteStoryId, setConfirmDeleteStoryId] = useState<string | null>(null);
  const [deletingStory, setDeletingStory] = useState(false);
  
  const [runningBrainId, setRunningBrainId] = useState<string | null>(null);
  
  const [isAddingNote, setIsAddingNote] = useState(false);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [extraField, setExtraField] = useState<"link" | "card" | "brain" | null>(null);
  const [noteContent, setNoteContent] = useState("");
  const [selectedBrainId, setSelectedBrainId] = useState<string>("none");
  const [attachments, setAttachments] = useState<StoryAttachment[]>([]);
  const [linkInput, setLinkInput] = useState("");
  const [extraText, setExtraText] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingAttachmentCount, setPendingAttachmentCount] = useState(0);
  const pendingAttachmentCountRef = useRef(0);
  const attachmentSlotsRef = useRef(0);

  useEffect(() => {
    attachmentSlotsRef.current = attachments.length + pendingAttachmentCount;
  }, [attachments.length, pendingAttachmentCount]);

  const reserveAttachmentSlot = () => {
    if (attachmentSlotsRef.current >= STORY_ATTACHMENT_LIMIT) return false;
    attachmentSlotsRef.current += 1;
    return true;
  };
  const releaseAttachmentSlot = () => {
    attachmentSlotsRef.current = Math.max(0, attachmentSlotsRef.current - 1);
  };

  const addFile = async (file: File) => {
    if (!reserveAttachmentSlot()) {
      toast({ title: "Attachment limit reached", description: `A Story can contain at most ${STORY_ATTACHMENT_LIMIT} attachments.`, variant: "destructive" });
      return;
    }
    pendingAttachmentCountRef.current += 1;
    setPendingAttachmentCount(pendingAttachmentCountRef.current);
    let committed = false;
    try {
      const kind = storyFileKind(file);
      let url = "";
      let html: string | undefined;
      if (kind === "html") {
        html = await file.text();
        if (html.length > STORY_TEXT_LIMIT) throw new Error("HTML is limited to 10,000 characters.");
      } else {
        url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read file."));
          reader.onerror = () => reject(new Error("Could not read file."));
          reader.readAsDataURL(file);
        });
      }
      setAttachments(prev => [...prev, { id: crypto.randomUUID(), kind, url, html, name: file.name, mimeType: file.type, sizeBytes: file.size, createdAt: Date.now() }]);
      committed = true;
    } catch (error) {
      toast({ title: "Attachment not added", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      pendingAttachmentCountRef.current = Math.max(0, pendingAttachmentCountRef.current - 1);
      setPendingAttachmentCount(pendingAttachmentCountRef.current);
      if (!committed) releaseAttachmentSlot();
    }
  };

  const [viewerState, setViewerState] = useState<{ userIdx: number, storyIdx: number, key: number, isPaused: boolean } | null>(null);
  const [progress, setProgress] = useState(0);
  const pointerDownTime = useRef<number>(0);
  const STORY_DURATION = 5000;
  const UPDATE_INTERVAL = 50;
  // Video stories override the 5s default with their real (clamped)
  // duration — set via onLoadedMetadata in the viewer. Ref-mirrored so the
  // interval tick reads the live value without re-creating the timer.
  const storyDurationRef = useRef(STORY_DURATION);

  // APEX FIX (BUG #1 + #5): ref-mirror of `progress` so the interval effect
  // doesn't depend on `progress` and recreate the timer every ~50ms tick.
  // Without this, each tick tears down + recreates the interval = ~100 cycles
  // per 5s story = visible jank on mid-tier Android + GC pressure.
  const progressRef = useRef(0);
  useEffect(() => { progressRef.current = progress; }, [progress]);

  // APEX FIX (BUG #5): session-scoped Set of story IDs already marked viewed.
  // Prevents the markAsViewed effect from re-writing the same `isViewed: true`
  // row every time `groupedStories` re-derives a new object reference (which
  // happens on every stories refetch — every 10s by default = infinite writes).
  const viewedStoryIdsRef = useRef<Set<string>>(new Set());

  // Group stories by user and sort chronologically
  const groupedStories = useMemo(() => {
    const groups: Record<string, Story[]> = {};
    stories.forEach(story => {
      if (!groups[story.userId]) groups[story.userId] = [];
      groups[story.userId].push(story);
    });
    Object.keys(groups).forEach(uid => {
      groups[uid].sort((a, b) => a.createdAt - b.createdAt);
    });
    return groups;
  }, [stories]);

  // Sort users: Current user -> Unseen stories -> Newest seen stories
  const orderedUserIds = useMemo(() => {
    return Object.keys(groupedStories).sort((a, b) => {
      const aIsOwn = a === user?.id || groupedStories[a].some((story) => story.isOwn === true);
      const bIsOwn = b === user?.id || groupedStories[b].some((story) => story.isOwn === true);
      if (aIsOwn && !bIsOwn) return -1;
      if (bIsOwn && !aIsOwn) return 1;
      const aHasUnseen = groupedStories[a].some(s => !s.isViewed);
      const bHasUnseen = groupedStories[b].some(s => !s.isViewed);
      if (aHasUnseen && !bHasUnseen) return -1;
      if (!aHasUnseen && bHasUnseen) return 1;
      const aLatest = Math.max(...groupedStories[a].map(s => s.createdAt));
      const bLatest = Math.max(...groupedStories[b].map(s => s.createdAt));
      return bLatest - aLatest;
    });
  }, [groupedStories, user?.id]);

  const closeViewer = useCallback(() => {
    triggerHaptic("light");
    setViewerState(null);
    setRunningBrainId(null);
    setConfirmDeleteStoryId(null);
    setProgress(0);
  }, []);

  const handleDeleteActiveStory = useCallback(async (storyId: string) => {
    if (deletingStory) return;
    setDeletingStory(true);
    try {
      await deleteStory(storyId);
      setConfirmDeleteStoryId(null);
      closeViewer();
      toast({
        title: "Story deleted",
        description: isShared ? "Removed from shared Stories." : "Removed from this device.",
      });
    } catch (error) {
      toast({
        title: "Could not delete Story",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDeletingStory(false);
    }
  }, [closeViewer, deleteStory, deletingStory, isShared, toast]);

  const handleNext = useCallback(() => {
    triggerHaptic("selection");
    if (!viewerState) return;
    const { userIdx, storyIdx } = viewerState;
    const currentUserId = orderedUserIds[userIdx];
    const userStoryCount = groupedStories[currentUserId].length;
    
    if (storyIdx < userStoryCount - 1) {
      setViewerState({ userIdx, storyIdx: storyIdx + 1, key: Date.now(), isPaused: false });
    } else if (userIdx < orderedUserIds.length - 1) {
      setViewerState({ userIdx: userIdx + 1, storyIdx: 0, key: Date.now(), isPaused: false });
    } else {
      closeViewer();
    }
    setProgress(0);
  }, [viewerState, orderedUserIds, groupedStories, closeViewer]);

  const handlePrev = useCallback(() => {
    triggerHaptic("selection");
    if (!viewerState) return;
    const { userIdx, storyIdx } = viewerState;
    
    if (progress > 20) {
      setViewerState({ userIdx, storyIdx, key: Date.now(), isPaused: false });
      setProgress(0);
      return;
    }
    
    if (storyIdx > 0) {
      setViewerState({ userIdx, storyIdx: storyIdx - 1, key: Date.now(), isPaused: false });
    } else if (userIdx > 0) {
      const prevUserId = orderedUserIds[userIdx - 1];
      setViewerState({ userIdx: userIdx - 1, storyIdx: groupedStories[prevUserId].length - 1, key: Date.now(), isPaused: false });
    } else {
      setViewerState({ userIdx, storyIdx, key: Date.now(), isPaused: false });
    }
    setProgress(0);
  }, [viewerState, progress, orderedUserIds, groupedStories]);

  useEffect(() => {
    if (progress >= 100) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate state-machine transition: when the progress timer crosses 100, advance to the next story; refactoring to derived state would change behavior (handleNext has side effects + multi-state updates).
      handleNext();
    }
  }, [progress, handleNext]);

  // APEX FIX (BUG #1 + #6): interval is set up ONCE per viewer session.
  // - progress is read from ref (no recreation per tick)
  // - document.hidden is observed via visibilitychange so the timer pauses
  //   when the user switches tabs (battery-friendly, fixes BUG #6)
  // - pausing via runningBrainId / isPaused / progress>=100 is handled by
  //   clearing the interval in those cases (still no per-tick recreation)
  //
  // APEX-OMEGA RESIDUE FIX (R1): the interval callback now NO-OPs when
  // progressRef.current >= 100. Previously, after the tick that brought
  // progress to 100, the OLD interval could fire ONE more time before the
  // effect cleanup ran (effects run after paint, not synchronously) —
  // progress would jump to 101, the progress>=100 effect would fire
  // handleNext() AGAIN, and the user would skip a story. The guard below
  // makes the tick idempotent: only ONE tick can cross the 100 threshold.
  useEffect(() => {
    if (!viewerState || runningBrainId || viewerState.isPaused) return undefined;

    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => {
        // APEX-OMEGA R1: don't advance past 100. handleNext() will fire
        // from the progress>=100 effect and recreate this interval with
        // a fresh viewerState.key. The old interval's cleanup will then
        // stop this timer. But in the gap between the 100-crossing tick
        // and the cleanup, the timer could fire again — this guard makes
        // that re-fire a no-op.
        if (progressRef.current >= 100) return;
        const next = Math.min(100, progressRef.current + (100 / (storyDurationRef.current / UPDATE_INTERVAL)));
        progressRef.current = next;
        setProgress(next);
      }, UPDATE_INTERVAL);
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const handleVisibility = () => {
      if (document.hidden) stop(); else start();
    };

    if (!document.hidden) start();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [viewerState, runningBrainId, viewerState?.isPaused]);

  // Per-story duration reset: every navigation stamps a new viewerState.key.
  // Video stories override this via onLoadedMetadata; text/image stories
  // keep the 5s default.
  useEffect(() => {
    storyDurationRef.current = STORY_DURATION;
  }, [viewerState?.key]);

  // APEX FIX (BUG #5): markAsViewed is now called AT MOST ONCE per story id
  // per session. The viewedStoryIdsRef Set short-circuits redundant IDB
  // writes that previously fired every time `groupedStories` re-derived.
  useEffect(() => {
    if (viewerState) {
      const currentUserId = orderedUserIds[viewerState.userIdx];
      const currentStory = groupedStories[currentUserId]?.[viewerState.storyIdx];
      if (currentStory && !currentStory.isViewed && !viewedStoryIdsRef.current.has(currentStory.id)) {
        viewedStoryIdsRef.current.add(currentStory.id);
        markAsViewed(currentStory.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally scoped to the specific viewerState fields the effect reads (userIdx/storyIdx), not the whole object (which also carries key/isPaused and would cause spurious re-runs).
  }, [viewerState?.userIdx, viewerState?.storyIdx, orderedUserIds, groupedStories, markAsViewed]);

  const handleStoryClick = (uid: string) => {
    triggerHaptic("selection");
    const userIdx = orderedUserIds.indexOf(uid);
    if (userIdx !== -1) {
      const userSt = groupedStories[uid];
      let firstUnseenIdx = userSt.findIndex(s => !s.isViewed);
      if (firstUnseenIdx === -1) firstUnseenIdx = 0;
      // eslint-disable-next-line react-hooks/purity -- Date.now() inside an event handler (handleStoryClick) to stamp a fresh viewerState.key per open; fires only on click, never during render.
      setViewerState({ userIdx, storyIdx: firstUnseenIdx, key: Date.now(), isPaused: false });
    }
  };

  const attachmentsFull = attachments.length + pendingAttachmentCount >= STORY_ATTACHMENT_LIMIT;
  const limitReached = () => toast({ title: "Attachment limit reached", description: `A Story can contain at most ${STORY_ATTACHMENT_LIMIT} attachments.`, variant: "destructive" });

  const addLink = () => {
    if (!reserveAttachmentSlot()) { limitReached(); return; }
    const url = safeStoryLink(linkInput);
    if (!url) { releaseAttachmentSlot(); toast({ title: "Enter a valid HTTP or HTTPS link", variant: "destructive" }); return; }
    setAttachments(prev => [...prev, { id: crypto.randomUUID(), kind: "link", url, name: url, createdAt: Date.now() }]);
    setLinkInput("");
    setExtraField(null);
  };

  const addTextCard = () => {
    if (!reserveAttachmentSlot()) { limitReached(); return; }
    setAttachments(prev => [...prev, { id: crypto.randomUUID(), kind: "text", url: "", html: extraText.trim(), name: "Text", createdAt: Date.now() }]);
    setExtraText("");
    setExtraField(null);
  };

  const toggleField = (field: "link" | "card" | "brain") => setExtraField(current => (current === field ? null : field));
  const runStoryAction = (id: string) => {
    if (id === "media") mediaInputRef.current?.click();
    else if (id === "file") fileInputRef.current?.click();
    else if (id === "link" || id === "card" || id === "brain") toggleField(id);
  };
  const storyActions = [
    { id: "media", label: "Photo or video", icon: ImageIcon, tone: "bg-emerald-500/15 text-emerald-500" },
    { id: "file", label: "File", icon: Paperclip, tone: "bg-sky-500/15 text-sky-500" },
    { id: "link", label: "Link", icon: LinkIcon, tone: "bg-violet-500/15 text-violet-500" },
    { id: "card", label: "Text card", icon: Type, tone: "bg-amber-500/15 text-amber-500" },
    ...(brains.length > 0 ? [{ id: "brain", label: "Brain", icon: BrainCircuit, tone: "bg-primary/15 text-primary" }] : []),
  ];

  const handlePublishStory = async () => {
    if (pendingAttachmentCount > 0 || !hasStoryPayload(noteContent, attachments) || !user || saving) return;
    setSaving(true);
    try {
      await addStory({
        userId: user.id,
        authorName: user.displayName || user.username || "Anonymous",
        authorAvatar: user.avatarUrl,
        type: storyPublicationType(attachments),
        content: noteContent.trim(),
        attachments,
        brainId: selectedBrainId !== "none" ? selectedBrainId : undefined,
      });
      setIsAddingNote(false);
      setNoteContent("");
      setAttachments([]);
      attachmentSlotsRef.current = 0;
      setSelectedBrainId("none");
      setExtraField(null);
      toast(isShared
        ? { title: "Story shared", description: "Your Story is now available to other people for 24 hours." }
        : { title: "Note saved on this device", description: "Stories are not currently synced to other devices." });
    } catch (error) {
      toast({ title: "Couldn't save note", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally { setSaving(false); }
  };

  if (isLoading) {
    return <div className="h-24 w-full bg-muted/20 animate-pulse rounded-xl mb-6"></div>;
  }

  const activeUserId = viewerState ? orderedUserIds[viewerState.userIdx] : null;
  const activeUserStories = activeUserId ? groupedStories[activeUserId] : null;
  const activeStory = activeUserStories && viewerState ? activeUserStories[viewerState.storyIdx] : null;
  // Viewer media — resolved absolute URLs (see lib/media.ts). Video wins
  // over image so a video story doesn't render its poster as a still.
  const activeVideoUrl = resolveMediaUrl(activeStory ? findStoryVideo(activeStory) : undefined);
  const activeImageUrl = activeStory && !activeVideoUrl ? resolveMediaUrl(findStoryImage(activeStory)) : undefined;

  return (
    <>
      {storiesError && (
        <div role="status" className="mb-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          Stories are temporarily unavailable: {storiesError}
        </div>
      )}
      <div className="w-full overflow-x-auto pb-4 mb-2 scrollbar-hide">
        {/* snap-x: tiles align on mobile swipe instead of resting mid-card */}
        <div className="flex gap-3 px-2 snap-x snap-mandatory">
          {/* Add Story card — same 9:16 tile shape as story cards so the tray
              reads as one consistent row (FB-style). */}
          <button
            type="button"
            aria-label="Add a story"
            className="flex-shrink-0 snap-start cursor-pointer group outline-none"
            onClick={() => setIsAddingNote(true)}
          >
            <div className="relative w-[4.75rem] sm:w-24 aspect-[3/4] rounded-xl border border-border bg-card hover:bg-muted/50 flex flex-col items-center justify-center gap-2 transition-all duration-200 group-hover:scale-[1.03] group-active:scale-[0.97]">
              <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center">
                <Plus className="w-5 h-5 text-primary" />
              </div>
              <span className="text-[11px] font-semibold text-muted-foreground">Add Story</span>
            </div>
          </button>

          {/* User Stories — FB-style INLINE PREVIEW CARDS: 9:16 tiles whose
              contents (live image, muted looping video, or text note) are
              visible WITHOUT tapping. The fullscreen viewer stays one tap
              away. Gradient ring = unseen; gray ring + dimmed = viewed. */}
          {orderedUserIds.map((uid) => {
            const userSt = groupedStories[uid];
            const allViewed = userSt.every(s => s.isViewed);
            const latest = userSt[userSt.length - 1];
            // Pick the strongest visual for the tile: video > image > text.
            const videoStory = userSt.find(s => findStoryVideo(s));
            const imageStory = userSt.find(s => findStoryImage(s));
            const previewStory = videoStory ?? imageStory ?? latest;
            const previewVideoUrl = videoStory ? resolveMediaUrl(findStoryVideo(videoStory)) : undefined;
            const previewImageUrl = imageStory ? resolveMediaUrl(findStoryImage(imageStory)) : undefined;
            // Poster = same story's image (helps the muted video preview
            // paint a frame instantly on slow mobile networks).
            const previewPoster = previewVideoUrl ? resolveMediaUrl(findStoryImage(previewStory)) : undefined;
            const previewText = previewStory.content?.trim() || "";
            const displayName = uid === user?.id ? "You" : latest.authorName.split(' ')[0];
            const hasBrain = !!(latest.brainId || previewStory.brainId);

            return (
              <button
                key={uid}
                type="button"
                aria-label={`View ${uid === user?.id ? "your" : `${latest.authorName.split(' ')[0]}'s`} stories`}
                onClick={() => handleStoryClick(uid)}
                className="flex-shrink-0 snap-start cursor-pointer group outline-none"
              >
                <div className={`relative w-[4.75rem] sm:w-24 aspect-[3/4] rounded-xl p-[2px] transition-transform duration-200 group-hover:scale-[1.03] group-active:scale-[0.97] ${allViewed ? "bg-border/60" : "bg-gradient-to-tr from-primary via-amber-500 to-yellow-400"}`}>
                  <div className={`relative w-full h-full rounded-[10px] overflow-hidden bg-card ${allViewed ? "opacity-85" : ""}`}>
                    {previewVideoUrl ? (
                      <SmartMedia src={previewVideoUrl} alt={`${displayName}'s story video`} isVideo poster={previewPoster} />
                    ) : previewImageUrl ? (
                      <SmartMedia src={previewImageUrl} alt={`${displayName}'s story`} isVideo={false} />
                    ) : previewText ? (
                      /* Text note preview — readable inside the tile */
                      <div className="w-full h-full flex items-center justify-center p-2.5 bg-gradient-to-br from-primary/20 via-muted to-accent/40">
                        <span className="text-[11px] leading-snug font-medium text-foreground text-center line-clamp-6 break-words">
                          {previewText.slice(0, 80)}{previewText.length > 80 ? "…" : ""}
                        </span>
                      </div>
                    ) : (
                      /* Fallback: avatar fills the tile (original behavior) */
                      <Avatar className="w-full h-full rounded-none">
                        <AvatarImage src={latest.authorAvatar} />
                        <AvatarFallback className="bg-muted text-sm rounded-none">{latest.authorName?.slice(0, 2).toUpperCase()}</AvatarFallback>
                      </Avatar>
                    )}

                    {/* Bottom scrim + name (FB-style tile caption) */}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2 pb-2 pt-7 pointer-events-none">
                      <p className="text-[11px] font-semibold text-white truncate drop-shadow-sm">{displayName}</p>
                    </div>

                    {/* Author avatar badge — top-left, ring lifts it off media */}
                    <Avatar className="absolute top-1.5 left-1.5 w-6 h-6 border-2 border-background/90 shadow-sm pointer-events-none">
                      <AvatarImage src={latest.authorAvatar} />
                      <AvatarFallback className="text-[9px] bg-muted rounded-none">{latest.authorName?.slice(0, 1).toUpperCase()}</AvatarFallback>
                    </Avatar>

                    {/* Video indicator — tiny film badge: the tile plays with
                        sound once opened in the viewer */}
                    {previewVideoUrl && (
                      <div className="absolute top-1.5 right-1.5 bg-black/50 backdrop-blur-sm rounded-full p-1 pointer-events-none">
                        <Film className="w-3 h-3 text-white" />
                      </div>
                    )}

                    {/* Brain badge — story links a decision brain */}
                    {hasBrain && !previewVideoUrl && (
                      <div className="absolute top-1.5 right-1.5 bg-primary/90 text-primary-foreground rounded-full p-1 shadow-sm pointer-events-none">
                        <BrainCircuit className="w-3 h-3" />
                      </div>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Story composer: one writing surface, an icon row for attachments and
          a Share button that stays in view. */}
      <Dialog open={isAddingNote} onOpenChange={setIsAddingNote}>
        <DialogContent className="flex max-h-[92dvh] max-w-lg flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-border/50 px-5 py-4 text-left">
            <DialogTitle>Create story</DialogTitle>
            <DialogDescription className="text-xs">
              {isShared ? "Visible to others for 24 hours." : "Saved on this device for 24 hours. Not uploaded or shared."}
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <div className="flex items-center gap-3">
              <Avatar className="h-10 w-10">
                <AvatarImage src={user?.avatarUrl} />
                <AvatarFallback className="bg-muted text-xs font-semibold">{(user?.displayName || user?.username || "?").slice(0, 2).toUpperCase()}</AvatarFallback>
              </Avatar>
              <span className="truncate text-sm font-semibold">{user?.displayName || user?.username || "You"}</span>
            </div>

            <textarea aria-label="Note text" value={noteContent} onChange={e => setNoteContent(e.target.value)} placeholder="What's happening?" maxLength={2000} rows={5} className="w-full resize-none rounded-2xl bg-muted/40 p-4 text-lg leading-relaxed outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring" />

            {attachments.length > 0 && (
              <ul className="space-y-2" aria-label="Story attachments">
                {attachments.map(a => (
                  <li key={a.id} className="flex items-center gap-3 rounded-xl border border-border/60 py-1.5 pl-3 pr-1.5 text-sm">
                    <span className="flex-1 truncate"><span className="capitalize text-muted-foreground">{a.kind}</span> · {a.name}</span>
                    <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0 rounded-full" aria-label={`Remove ${a.name || a.kind}`} onClick={() => { releaseAttachmentSlot(); setAttachments(prev => prev.filter(item => item.id !== a.id)); }}><X className="h-4 w-4" /></Button>
                  </li>
                ))}
              </ul>
            )}

            {extraField === "link" && (
              <div className="flex gap-2">
                <Input id="story-link" aria-label="Link address" autoFocus value={linkInput} onChange={e => setLinkInput(e.target.value)} placeholder="https://example.com" className="h-11 rounded-xl" />
                <Button type="button" className="h-11 rounded-xl" onClick={addLink}>Add</Button>
              </div>
            )}
            {extraField === "card" && (
              <div className="space-y-2">
                <textarea aria-label="Text card" autoFocus value={extraText} maxLength={STORY_TEXT_LIMIT} onChange={e => setExtraText(e.target.value)} placeholder="Longer text shown as its own card" rows={3} className="w-full rounded-xl border border-border/60 bg-background p-3 text-sm" />
                <Button type="button" size="sm" className="rounded-full" disabled={!extraText.trim() || attachmentsFull} onClick={addTextCard}>Add card</Button>
              </div>
            )}

            {brains.length > 0 && extraField === "brain" && (
              <Select value={selectedBrainId} onValueChange={setSelectedBrainId}>
                <SelectTrigger aria-label="Attach a Brain" className="h-11 rounded-xl">
                  <SelectValue placeholder="Select a Brain" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No Brain</SelectItem>
                  {brains.map(b => (
                    <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="space-y-3 border-t border-border/50 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
            <input ref={mediaInputRef} id="story-media" type="file" tabIndex={-1} aria-hidden="true" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" className="hidden" onChange={e => { const file = e.target.files?.[0]; if (file) void addFile(file); e.target.value = ""; }} />
            <input ref={fileInputRef} id="story-file" type="file" tabIndex={-1} aria-hidden="true" accept="application/pdf,.pdf,text/html,.html,.htm" className="hidden" onChange={e => { const file = e.target.files?.[0]; if (file) void addFile(file); e.target.value = ""; }} />
            <div className="grid grid-flow-col auto-cols-fr gap-1" role="group" aria-label="Add to your story">
              {storyActions.map(({ id, label, icon: Icon, tone }) => (
                <button key={id} type="button" onClick={() => runStoryAction(id)} disabled={attachmentsFull && id !== "brain"} aria-pressed={extraField === id ? true : undefined} className="flex flex-col items-center gap-1.5 rounded-xl py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 disabled:opacity-40 aria-pressed:bg-muted/60 aria-pressed:text-foreground">
                  <span className={`flex h-10 w-10 items-center justify-center rounded-full ${tone}`}><Icon className="h-5 w-5" /></span>
                  {label}
                </button>
              ))}
            </div>
            <p className="text-center text-[11px] text-muted-foreground">Up to {STORY_ATTACHMENT_LIMIT} attachments · photos and files 1 MB, videos 10 MB</p>
            <Button className="h-11 w-full rounded-xl text-[15px] font-semibold" onClick={handlePublishStory} disabled={!hasStoryPayload(noteContent, attachments) || saving || pendingAttachmentCount > 0}>{pendingAttachmentCount > 0 ? "Adding attachment…" : saving ? "Sharing…" : "Share story"}</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Story Viewer Modal */}
      <Dialog open={!!viewerState} onOpenChange={(open) => !open && closeViewer()}>
        <DialogContent className="max-w-md p-0 overflow-hidden bg-black/95 border-border shadow-2xl h-[80vh] flex flex-col justify-between max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none max-sm:pb-0">
          <AnimatePresence mode="wait">
            {viewerState && activeStory && !runningBrainId && (
              <motion.div 
                key={activeStory.id}
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 1.05 }}
                className="w-full h-full flex flex-col p-6 text-white relative select-none"
              >
                {/* Progress Bars */}
                <div className="absolute top-2 left-2 right-2 z-50 flex gap-1">
                  {activeUserStories?.map((story, idx) => (
                    <div key={story.id} className="h-1 flex-1 bg-white/30 rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-white transition-all duration-75 ease-linear"
                        style={{
                          width: idx < viewerState.storyIdx ? "100%" : idx === viewerState.storyIdx ? `${progress}%` : "0%"
                        }}
                      />
                    </div>
                  ))}
                </div>

                {/* Left/Right Click Areas */}
                <div className="absolute inset-0 z-40 flex mt-6">
                  <div 
                    className="w-1/3 h-full cursor-pointer" 
                    onPointerDown={() => {
                      pointerDownTime.current = Date.now();
                      setViewerState(prev => prev ? { ...prev, isPaused: true } : null);
                    }}
                    onPointerUp={() => {
                      setViewerState(prev => prev ? { ...prev, isPaused: false } : null);
                      if (Date.now() - pointerDownTime.current < 200) handlePrev();
                    }}
                    onPointerLeave={() => setViewerState(prev => prev ? { ...prev, isPaused: false } : null)}
                  />
                  <div 
                    className="w-2/3 h-full cursor-pointer" 
                    onPointerDown={() => {
                      pointerDownTime.current = Date.now();
                      setViewerState(prev => prev ? { ...prev, isPaused: true } : null);
                    }}
                    onPointerUp={() => {
                      setViewerState(prev => prev ? { ...prev, isPaused: false } : null);
                      if (Date.now() - pointerDownTime.current < 200) handleNext();
                    }}
                    onPointerLeave={() => setViewerState(prev => prev ? { ...prev, isPaused: false } : null)}
                  />
                </div>

                {/* Story Header */}
                <div className="flex items-center justify-between gap-3 mb-8 mt-4 relative z-50 pointer-events-none">
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar className="w-10 h-10 border border-white/20 shrink-0">
                      <AvatarImage src={activeStory.authorAvatar} />
                      <AvatarFallback>{activeStory.authorName?.slice(0,2)}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <h3 className="font-medium truncate">{activeStory.authorName}</h3>
                      <p className="text-xs text-white/60">
                        {new Date(activeStory.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                  </div>

                  {(activeStory.userId === user?.id || activeStory.isOwn === true) && (
                    <div className="pointer-events-auto flex items-center gap-1.5 pr-7">
                      {confirmDeleteStoryId === activeStory.id ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={deletingStory}
                            onClick={() => void handleDeleteActiveStory(activeStory.id)}
                            className="h-7 rounded-full px-2.5 text-xs"
                          >
                            {deletingStory ? "Deleting…" : "Delete"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={deletingStory}
                            onClick={() => {
                              setConfirmDeleteStoryId(null);
                              setViewerState((prev) => (prev ? { ...prev, isPaused: false } : null));
                            }}
                            className="h-7 rounded-full px-2.5 text-xs"
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label="Delete story"
                          onClick={() => {
                            setViewerState((prev) => (prev ? { ...prev, isPaused: true } : null));
                            setConfirmDeleteStoryId(activeStory.id);
                          }}
                          className="h-8 w-8 rounded-full bg-black/40 text-white hover:bg-destructive hover:text-white"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex-1 flex flex-col items-center justify-center text-center relative z-30 pointer-events-none">
                  {activeStory.type === "note" && !activeVideoUrl && !activeImageUrl ? (
                    <div className="bg-white/10 backdrop-blur-md p-8 rounded-[24px] border border-white/20">
                      {activeStory.content?.trim() ? (
                        <p className="text-2xl font-serif leading-relaxed">
                          {activeStory.content}
                        </p>
                      ) : (
                        <p className="text-base text-white/80">
                          Open the attachment below to view this Story.
                        </p>
                      )}
                    </div>
                  ) : activeVideoUrl ? (
                    /* Video story — the user tapped to open it, so sound is
                       allowed (mobile autoplay policies permit audio after a
                       user gesture). The player sits ABOVE the tap-to-navigate
                       zones (z-40) so controls/seeking work; the screen edges
                       still navigate. Real duration drives the progress bar
                       via clampStoryVideoDuration (clamped 3s–60s). */
                    <div className="relative z-[45] pointer-events-auto flex flex-col items-center gap-4 max-w-full">
                      <video
                        key={activeStory.id}
                        src={activeVideoUrl}
                        controls
                        autoPlay
                        playsInline
                        preload="metadata"
                        className="max-h-[55vh] max-w-full rounded-[16px] bg-black/70"
                        onLoadedMetadata={(e) => {
                          storyDurationRef.current = clampStoryVideoDuration(e.currentTarget.duration);
                        }}
                        onError={(e) => {
                          // Unfetchable source → hide the dead player; the
                          // note text below still renders (graceful mobile
                          // fallback, no broken player chrome).
                          e.currentTarget.style.display = "none";
                        }}
                      />
                      {activeStory.content && (
                        <div className="bg-white/10 backdrop-blur-md px-6 py-4 rounded-[18px] border border-white/20 max-w-md">
                          <p className="text-lg font-serif leading-relaxed">
                            {activeStory.content}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Media story (image) — absolute URL + no-referrer. */
                    <div className="flex flex-col items-center gap-4 max-w-full">
                      <img
                        src={activeImageUrl}
                        alt="Story"
                        loading="eager"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          e.currentTarget.style.display = "none";
                        }}
                        className="max-h-[60vh] max-w-full rounded-[16px] object-contain pointer-events-none"
                      />
                      {activeStory.content && (
                        <div className="bg-white/10 backdrop-blur-md px-6 py-4 rounded-[18px] border border-white/20 max-w-md">
                          <p className="text-lg font-serif leading-relaxed">
                            {activeStory.content}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {activeStory.attachments && activeStory.attachments.length > 0 && (
                  <div className="relative z-50 pointer-events-auto max-h-[24vh] overflow-y-auto rounded-xl bg-black/80 border border-white/20 p-3 space-y-2 text-sm">
                    <Button size="sm" variant="secondary" onClick={() => setViewerState(prev => prev ? { ...prev, isPaused: !prev.isPaused } : null)}>{viewerState.isPaused ? "Resume story" : "Pause to read attachments"}</Button>
                    {activeStory.attachments.map(a => {
                      const safeLink = a.kind === "link" ? safeStoryLink(a.url) : null;
                      const safeFileUrl = a.kind === "file" ? safeStoryLink(a.url) : null;
                      return <div key={a.id} className="break-words">{safeLink ? <a href={safeLink} target="_blank" rel="noopener noreferrer" className="underline">{a.name || "Open link"}</a> : a.kind === "file" && /^data:(application\/pdf|application\/octet-stream);base64,/i.test(a.url) ? <a href={a.url} download={a.name || "attachment.pdf"} className="underline">Download {a.name || "PDF"}</a> : safeFileUrl ? <a href={safeFileUrl} target="_blank" rel="noopener noreferrer" className="underline">Open {a.name || "PDF"}</a> : (a.kind === "text" || a.kind === "html") ? <details onToggle={() => setViewerState(prev => prev ? { ...prev, isPaused: true } : null)}><summary>{a.name || a.kind}</summary><StorySafeText text={a.html} /></details> : <span>{a.name || a.kind}</span>}</div>;
                    })}
                  </div>
                )}

                {activeStory.brainId && (
                  <div className="mt-8 mb-4 relative z-50">
                    <button
                      type="button"
                      className="w-full text-left bg-white/10 border border-white/20 p-4 rounded-[16px] flex items-center justify-between backdrop-blur-sm cursor-pointer hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors"
                      onClick={() => setRunningBrainId(activeStory.brainId!)}
                      aria-label="Run attached Brain"
                    >
                      <div className="flex items-center gap-3">
                         <div className="w-10 h-10 bg-primary/20 rounded-full flex items-center justify-center border border-primary/30">
                           <BrainCircuit className="w-5 h-5 text-primary" />
                         </div>
                         <div className="text-left">
                           <p className="text-sm font-medium">Attached Brain</p>
                           <p className="text-xs text-white/60">Tap to run this module</p>
                         </div>
                      </div>
                      <span
                        aria-hidden="true"
                        className="w-9 h-9 rounded-full bg-white text-black inline-flex items-center justify-center shrink-0"
                      >
                        <Play className="w-4 h-4 ml-0.5" />
                      </span>
                    </button>
                  </div>
                )}
              </motion.div>
            )}

            {runningBrainId && (
              <motion.div 
                key="runtime"
                initial={{ opacity: 0, y: 50 }}
                animate={{ opacity: 1, y: 0 }}
                className="w-full h-full bg-background flex flex-col relative"
              >
                <div className="flex items-center justify-between p-2 border-b bg-card">
                  <span className="text-sm font-medium ml-2">Running Brain</span>
                  <Button variant="ghost" size="sm" onClick={() => setRunningBrainId(null)}>Close</Button>
                </div>
                <div className="flex-1 overflow-hidden relative">
                   <RuntimeEngine 
                     brain={brains.find(b => b.id === runningBrainId) || null} 
                     isOpen={!!runningBrainId}
                     onClose={() => setRunningBrainId(null)} 
                   />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </DialogContent>
      </Dialog>
    </>
  );
}
