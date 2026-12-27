import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Brain, Node, NodeAttachment } from "@/lib/types";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { loadLocalBrainData } from "@/lib/local-brain-access";
import { isOwnedLocalNode } from "@/lib/local-record-policy";
import { resolveBranchDecision, resolveStartNodeId } from "@/lib/brain-runtime";
import { useAuth } from "@/components/auth/AuthContext";
import { Bot, RotateCcw, AlertTriangle, CheckCircle2, X, FileCode2, FileText, Copy, Check, Share2, ArrowLeft, ArrowRight } from "lucide-react";
import { motion, AnimatePresence, type PanInfo } from "framer-motion";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useToast } from "@/hooks/use-toast";
import { trackEvent } from "@/lib/analytics";
import { triggerHaptic } from "@/lib/device";
import { useTimeout } from "@/hooks/use-timeout";

interface BrainChatRuntimeProps {
  brain: Brain | null;
  initialNodes?: Node[];
  isOpen: boolean;
  onClose: () => void;
}

function restoreSavedSession(loadedNodes: Node[], defaultRootId: string | null, key: string | null) {
  let restoredNodeId: string | null = resolveStartNodeId(loadedNodes, defaultRootId);
  let restoredPath: { node: Node; decision?: boolean }[] = [];
  if (key) {
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const saved: unknown = JSON.parse(raw);
        if (!saved || typeof saved !== "object") throw new Error("Invalid resume data");
        const value = saved as { currentNodeId?: unknown; pathNodeIds?: unknown };
        if (typeof value.currentNodeId !== "string" || !Array.isArray(value.pathNodeIds)) {
          throw new Error("Invalid resume data");
        }
        const nodeMap = new Map(loadedNodes.map((node) => [node.id, node]));
        if (nodeMap.has(value.currentNodeId)) {
          restoredNodeId = value.currentNodeId;
          restoredPath = value.pathNodeIds.flatMap((entry: unknown) => {
            if (!entry || typeof entry !== "object") return [];
            const item = entry as { id?: unknown; decision?: unknown };
            if (typeof item.id !== "string") return [];
            const node = nodeMap.get(item.id);
            if (!node) return [];
            const restored: { node: Node; decision?: boolean } = { node };
            if (typeof item.decision === "boolean") restored.decision = item.decision;
            return [restored];
          });
        }
      }
    } catch {
      // Corrupt resume data is ignored; the verified Brain still opens at root.
    }
  }
  return { restoredNodeId, restoredPath };
}

export function BrainChatRuntime({ brain: requestedBrain, initialNodes, isOpen, onClose }: BrainChatRuntimeProps) {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const requestedBrainId = requestedBrain?.id ?? null;
  const [runData, setRunData] = useState<{
    ownerId: string;
    brainId: string;
    brain: Brain;
    nodes: Node[];
    rootNodeId: string | null;
  } | null>(null);
  const [loadError, setLoadError] = useState<{
    ownerId: string;
    brainId: string;
    message: string;
  } | null>(null);
  const [navState, setNavState] = useState<{
    sessionKey: string;
    currentNodeId: string | null;
    path: { node: Node; decision?: boolean }[];
  } | null>(null);
  const [isCopied, setIsCopied] = useState(false);
  const { schedule: scheduleCopiedReset } = useTimeout();
  const { toast } = useToast();
  const scrollRef = useRef<HTMLDivElement>(null);

  const directError = isOpen && ownerId && requestedBrain && initialNodes && requestedBrain.localOwnerId !== ownerId
    ? {
        ownerId,
        brainId: requestedBrain.id,
        message: "This brain is not available to the active account.",
      }
    : null;
  const directRun = useMemo(() => {
    if (!isOpen || !ownerId || !requestedBrain || !initialNodes || requestedBrain.localOwnerId !== ownerId) {
      return null;
    }
    return {
      ownerId,
      brainId: requestedBrain.id,
      brain: requestedBrain,
      nodes: initialNodes,
      rootNodeId: requestedBrain.root_node_id ?? null,
    };
  }, [initialNodes, isOpen, ownerId, requestedBrain]);

  const currentRun = directRun ?? (runData?.ownerId === ownerId && runData.brainId === requestedBrainId
    ? runData
    : null);
  const signedOutLoadError = isOpen && requestedBrainId && !ownerId
    ? { ownerId: "signed-out", brainId: requestedBrainId, message: "Sign in to run this brain." }
    : null;
  const brain = isOpen ? currentRun?.brain ?? null : null;
  const nodes = useMemo(() => currentRun?.nodes ?? [], [currentRun?.nodes]);
  // Resume state is account- and Brain-scoped; a second account can never
  // restore the first account's path or current node.
  const resumeKey = requestedBrain && ownerId
    ? `brainRunResume:${encodeURIComponent(ownerId)}:${encodeURIComponent(requestedBrain.id)}`
    : null;
  const activeSessionKey = `${ownerId ?? "signed-out"}:${requestedBrainId ?? "none"}`;
  const defaultSession = useMemo(
    () => (currentRun ? restoreSavedSession(currentRun.nodes, currentRun.rootNodeId, resumeKey) : { restoredNodeId: null, restoredPath: [] }),
    [currentRun, resumeKey],
  );
  const currentNodeId = navState?.sessionKey === activeSessionKey ? navState.currentNodeId : defaultSession.restoredNodeId;
  const path = useMemo(
    () => (navState?.sessionKey === activeSessionKey ? navState.path : defaultSession.restoredPath),
    [activeSessionKey, defaultSession.restoredPath, navState],
  );

  useEffect(() => {
    let cancelled = false;
    if (!requestedBrainId || !isOpen) return () => { cancelled = true; };
    if (!ownerId) return () => { cancelled = true; };
    if (initialNodes && requestedBrain) return () => { cancelled = true; };
    const brainId = requestedBrainId;

    void loadLocalBrainData(brainId, ownerId).then((data) => {
      if (cancelled) return;
      if (!data || data.brain.localOwnerId !== ownerId) {
        throw new Error("This brain is not available to the active account.");
      }
      const loadedNodes = data.nodes.filter((node) => isOwnedLocalNode(node, ownerId, brainId));
      setNavState(null);
      setRunData({
        ownerId,
        brainId,
        brain: data.brain,
        nodes: loadedNodes,
        rootNodeId: data.brain.root_node_id ?? null,
      });
      setLoadError(null);
    }).catch((error: unknown) => {
      if (cancelled) return;
      setRunData(null);
      setLoadError({
        ownerId,
        brainId,
        message: error instanceof Error ? error.message : "This brain could not be loaded.",
      });
    });
    return () => { cancelled = true; };
  }, [requestedBrain, requestedBrainId, initialNodes, isOpen, ownerId]);

  // APEX-OMEGA R3: persist current state to sessionStorage on every change.
  // Throttled via rAF so rapid decisions don't hammer sessionStorage.
  const saveResumeRef = useRef<number | null>(null);
  useEffect(() => {
    if (!resumeKey || !isOpen || !brain) return undefined;
    if (saveResumeRef.current !== null) {
      cancelAnimationFrame(saveResumeRef.current);
    }
    saveResumeRef.current = requestAnimationFrame(() => {
      saveResumeRef.current = null;
      try {
        sessionStorage.setItem(
          resumeKey,
          JSON.stringify({
            currentNodeId,
            pathNodeIds: path.map(p => ({ id: p.node.id, decision: p.decision })),
          }),
        );
      } catch {
        // sessionStorage may be unavailable (private mode) — best-effort.
      }
    });
    return () => {
      if (saveResumeRef.current !== null) {
        cancelAnimationFrame(saveResumeRef.current);
      }
    };
  }, [resumeKey, isOpen, brain, currentNodeId, path]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [path, currentNodeId]);

  const currentNode = nodes.find(n => n.id === currentNodeId);

  const handleClose = useCallback(() => {
    setNavState(null);
    onClose();
  }, [onClose]);

  const handleDecision = useCallback((decision: boolean) => {
    if (!currentNode) return;

    const resolution = resolveBranchDecision(nodes, currentNode, decision);
    if (resolution.status === "missing_target") {
      triggerHaptic("warning");
      toast({
        title: "Broken branch",
        description: `The ${decision ? "Yes" : "No"} branch points to a node that no longer exists.`,
        variant: "destructive",
      });
      return;
    }
    if (resolution.status === "unwired") {
      triggerHaptic("warning");
      toast({
        title: "No branch wired",
        description: `This question has no ${decision ? "Yes" : "No"} branch yet.`,
        variant: "destructive",
      });
      return;
    }

    if (resolution.nextNode.node_type === "outcome") {
      triggerHaptic("success");
      // APEX-OMEGA R3: clear resume state on outcome — the run is complete.
      // Don't restore a finished session next time the user opens the brain.
      if (resumeKey) {
        try { sessionStorage.removeItem(resumeKey); } catch { /* ignore */ }
      }
    } else {
      triggerHaptic("selection");
    }
    setNavState((prev) => {
      const prevPath = prev?.sessionKey === activeSessionKey ? prev.path : defaultSession.restoredPath;
      return {
        sessionKey: activeSessionKey,
        currentNodeId: resolution.nextNodeId,
        path: [...prevPath, { node: currentNode, decision }],
      };
    });
  }, [activeSessionKey, currentNode, defaultSession.restoredPath, nodes, resumeKey, toast]);

  const handleRestart = () => {
    triggerHaptic("light");
    setNavState({
      sessionKey: activeSessionKey,
      currentNodeId: resolveStartNodeId(nodes, currentRun?.rootNodeId ?? brain?.root_node_id),
      path: [],
    });
    // APEX-OMEGA R3: explicit restart clears resume state too.
    if (resumeKey) {
      try { sessionStorage.removeItem(resumeKey); } catch { /* ignore */ }
    }
  };

  // Task 9: swipe gestures for the current question node.
  // Swipe right = Yes, swipe left = No. Buttons remain as a fallback.
  const SWIPE_THRESHOLD = 60; // px — minimum horizontal travel to register
  const handleSwipeEnd = useCallback((_e: unknown, info: PanInfo) => {
    if (Math.abs(info.offset.x) < SWIPE_THRESHOLD) return;
    handleDecision(info.offset.x > 0);
  }, [handleDecision]);

  // Task 9b: helper — does a node have an image attachment?
  // Used to decide text sizing (large when no image, normal when image present).
  const hasImage = (node?: Node | null): boolean => {
    if (!node?.attachments || node.attachments.length === 0) return false;
    return node.attachments.some((a: NodeAttachment) => a.type === "image");
  };

  const visibleLoadError = isOpen && (signedOutLoadError ?? directError ?? (loadError && loadError.brainId === requestedBrainId &&
    (loadError.ownerId === ownerId || (!ownerId && loadError.ownerId === "signed-out"))
    ? loadError
    : null));
  if (visibleLoadError) {
    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
        <DialogContent className="max-w-md bg-background border-border">
          <h2 className="text-base font-semibold">Brain unavailable</h2>
          <p className="text-sm text-muted-foreground">{visibleLoadError.message}</p>
          <Button variant="outline" onClick={handleClose}>Close</Button>
        </DialogContent>
      </Dialog>
    );
  }
  if (!brain) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent className="max-w-2xl h-[80vh] sm:h-[85vh] bg-background border-border flex flex-col p-0 overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3 border-b border-border/50 flex flex-col gap-2 bg-card z-10 sticky top-0 backdrop-blur-xl">
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-3">
              <Avatar className="h-10 w-10 border border-primary/20">
                <AvatarFallback className="bg-primary/10 text-primary">
                  <Bot size={20} />
                </AvatarFallback>
              </Avatar>
              <div>
                <h2 className="text-base font-semibold text-foreground leading-none">{brain.title}</h2>
                <span className="text-[11px] font-medium text-primary">Expert Brain Active</span>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" size="icon" aria-label="Restart brain" onClick={handleRestart} className="h-8 w-8 text-muted-foreground hover:text-foreground">
                <RotateCcw className="w-4 h-4" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Close brain chat" onClick={handleClose} className="h-8 w-8 text-muted-foreground hover:text-foreground">
                <X className="w-4 h-4" />
              </Button>
            </div>
          </div>
          {path.length > 0 && (
            <div className="flex gap-1 overflow-x-auto pb-1 mt-1 scrollbar-hide">
              {path.map((step, idx) => (
                <div key={idx} className="shrink-0 text-[10px] font-medium px-2 py-0.5 rounded bg-muted/50 text-foreground border border-border/50">
                  {step.node.question_text?.substring(0, 20)}... <span className={step.decision ? "text-primary" : "text-destructive"}>{step.decision ? "YES" : "NO"}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Chat Area */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-6 scroll-smooth bg-muted/20">
          <AnimatePresence initial={false}>
            {/* History */}
            {path.map((step, idx) => (
              <div key={idx} className="space-y-6">
                {/* Expert Question Bubble */}
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-start gap-3 max-w-[85%]"
                >
                  <Avatar className="h-8 w-8 shrink-0 mt-1">
                    <AvatarFallback className="bg-primary/10 text-primary text-xs">
                      <Bot size={16} />
                    </AvatarFallback>
                  </Avatar>
                  <div className="bg-card border border-border/50 rounded-[16px] rounded-tl-sm px-4 py-3 shadow-sm text-sm text-foreground flex flex-col gap-2">
                    <div>{step.node.question_text}</div>
                    {step.node.attachments && step.node.attachments.length > 0 && (
                      <div className="flex flex-col gap-2 mt-2">
                        {step.node.attachments.map((att, i) => <AttachmentPreview key={i} attachment={att} />)}
                      </div>
                    )}
                  </div>
                </motion.div>

                {/* User Answer Bubble */}
                {step.decision !== undefined && (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="flex justify-end w-full"
                  >
                    <div className="bg-primary text-primary-foreground rounded-[16px] rounded-tr-sm px-5 py-2.5 shadow-sm text-sm font-medium">
                      {step.decision ? "Yes" : "No"}
                    </div>
                  </motion.div>
                )}
              </div>
            ))}

            {/* Current Node */}
            {currentNode ? (
              <motion.div
                key={currentNode.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex items-start gap-3 max-w-[85%]"
              >
                <Avatar className="h-8 w-8 shrink-0 mt-1">
                  <AvatarFallback className="bg-primary/10 text-primary text-xs">
                    <Bot size={16} />
                  </AvatarFallback>
                </Avatar>
                
                {currentNode.node_type === "question" ? (
                  // Task 9: swipeable question card. Swipe right = Yes, left = No.
                  // Text is large + centered when no image attachment; normal size when image present.
                  <motion.div
                    drag="x"
                    dragConstraints={{ left: 0, right: 0 }}
                    dragElastic={0.6}
                    onDragEnd={handleSwipeEnd}
                    whileDrag={{ scale: 1.02 }}
                    className={`bg-card border border-border/50 rounded-[16px] rounded-tl-sm shadow-sm text-foreground flex flex-col gap-3 cursor-grab active:cursor-grabbing select-none ${hasImage(currentNode) ? "px-4 py-3 text-base" : "px-6 py-8 text-xl font-semibold text-center items-center justify-center min-h-[140px]"}`}
                  >
                    {/* Swipe hint arrows — subtle, fade when dragging */}
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground/60 uppercase tracking-wider font-medium pointer-events-none">
                      <span className="flex items-center gap-1"><ArrowLeft className="w-3 h-3" /> No</span>
                      <span>Swipe to answer</span>
                      <span className="flex items-center gap-1">Yes <ArrowRight className="w-3 h-3" /></span>
                    </div>
                    <div>{currentNode.question_text}</div>
                    {currentNode.attachments && currentNode.attachments.length > 0 && (
                      <div className="flex flex-col gap-2 mt-2">
                        {currentNode.attachments.map((att, i) => <AttachmentPreview key={i} attachment={att} />)}
                      </div>
                    )}
                  </motion.div>
                ) : (
                  <div className="bg-card border border-primary/20 rounded-[16px] rounded-tl-sm p-5 shadow-md w-full flex flex-col gap-3">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-5 h-5 text-primary" />
                      <span className="font-semibold text-primary">Diagnostic Complete</span>
                    </div>
                    <h3 className="text-lg font-bold text-foreground">{currentNode.result_text}</h3>
                    {currentNode.next_steps && (
                      <div className="bg-muted/50 rounded-[16px] p-3 text-sm text-foreground/80 whitespace-pre-wrap border border-border/50">
                        {currentNode.next_steps}
                      </div>
                    )}
                    {currentNode.attachments && currentNode.attachments.length > 0 && (
                      <div className="flex flex-col gap-2 mt-2">
                        {currentNode.attachments.map((att, i) => <AttachmentPreview key={i} attachment={att} />)}
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex items-start gap-3 max-w-[85%]"
              >
                <Avatar className="h-8 w-8 shrink-0 mt-1">
                  <AvatarFallback className="bg-destructive/10 text-destructive text-xs">
                    <AlertTriangle size={16} />
                  </AvatarFallback>
                </Avatar>
                <div className="bg-destructive/5 border border-destructive/20 text-destructive rounded-[16px] rounded-tl-sm px-4 py-3 shadow-sm text-sm">
                  Engine Halted. Incomplete logic path.
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Input Area */}
        <div className="p-4 bg-card border-t border-border/50 relative z-10">
          {currentNode?.node_type === "question" ? (
            <div className="flex gap-3">
              <Button 
                onClick={() => handleDecision(true)} 
                className="flex-1 h-12 text-base font-semibold shadow-sm transition-transform active:scale-95"
              >
                Yes
              </Button>
              <Button 
                onClick={() => handleDecision(false)} 
                variant="secondary"
                className="flex-1 h-12 text-base font-semibold shadow-sm transition-transform active:scale-95"
              >
                No
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button 
                variant={isCopied ? "default" : "secondary"}
                className="flex-1 h-11 text-xs font-semibold rounded-full gap-2 transition-all cursor-pointer"
                onClick={async () => {
                  triggerHaptic("selection");
                  const shareText = `🧠 Brain Diagnostic Result: ${brain.title}\n✅ Result: ${currentNode?.result_text || "Complete"}\n📋 Next Steps: ${currentNode?.next_steps || "None"}\n\nRan with MindSpool: ${window.location.origin}`;
                  try {
                    if (!navigator.clipboard?.writeText) {
                      throw new Error("Clipboard unavailable");
                    }
                    await navigator.clipboard.writeText(shareText);
                    setIsCopied(true);
                    scheduleCopiedReset(() => setIsCopied(false), 2500);
                    toast({
                      title: "Result Copied to Clipboard! 📋",
                      description: "Your diagnostic conclusion and next steps are copied.",
                    });
                    void trackEvent("puzzle_score_copied", { type: "diagnostic_chat", brainId: brain.id });
                  } catch {
                    toast({
                      title: "Clipboard unavailable",
                      description: "Could not copy result automatically.",
                      variant: "destructive",
                    });
                  }
                }}
              >
                {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{isCopied ? "Copied!" : "Copy Result"}</span>
              </Button>

              <Button 
                variant="outline" 
                className="h-11 px-4 text-xs font-semibold rounded-full gap-2 cursor-pointer border-border/60"
                onClick={async () => {
                  triggerHaptic("selection");
                  const shareText = `🧠 Just resolved "${brain.title}" using MindSpool!\nOutcome: ${currentNode?.result_text}`;
                  if (typeof navigator !== "undefined" && navigator.share) {
                    try {
                      await navigator.share({
                        title: brain.title,
                        text: shareText,
                        url: window.location.origin,
                      });
                      void trackEvent("puzzle_score_shared", { channel: "native_share", brainId: brain.id });
                      return;
                    } catch (err) {
                      if ((err as { name?: string } | null)?.name === "AbortError") return;
                    }
                  }
                  window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(window.location.origin)}`, "_blank", "noopener,noreferrer");
                }}
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share</span>
              </Button>

              <Button onClick={handleRestart} variant="outline" className="h-11 px-4 text-xs font-semibold rounded-full border-border/60">
                <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> Reset
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AttachmentPreview({ attachment }: { attachment: NodeAttachment }) {
  if (attachment.type === "image") {
    return (
      <div className="border border-border/50 rounded overflow-hidden max-w-sm">
        <img src={attachment.data} alt={attachment.name} loading="lazy" decoding="async" className="w-full h-auto object-contain" />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 p-2 border border-border/50 rounded bg-muted/20 text-xs">
      {attachment.type === "pdf" ? <FileText className="w-4 h-4 text-primary" /> : <FileCode2 className="w-4 h-4 text-primary" />}
      <span className="truncate font-medium">{attachment.name}</span>
    </div>
  );
}
