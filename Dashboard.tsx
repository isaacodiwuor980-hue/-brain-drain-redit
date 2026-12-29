import { env } from "@/lib/env";
import { useEffect, useState } from "react";
import { useSearch } from "wouter";
import { Brain, BrainData, Branch, Node } from "@/lib/types";
import { idb } from "@/lib/db";
import { useDatabase } from "@/hooks/use-database";
import { useToast } from "@/hooks/use-toast";
import { BrainCard } from "./BrainCard";
import { BrainDrawer } from "./BrainDrawer";
import { WizardModal } from "./WizardModal";
import { ExpertInterviewSidebar } from "./ExpertInterviewSidebar";
import { ImportModal } from "./ImportModal";
import { RuntimeEngine } from "./RuntimeEngine";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Search, Plus, Network, Share, Download, PlayCircle } from "lucide-react";
import { collectLocalBrainExport } from "@/lib/brain-local-export";
import { createLocalBrainBranchExport } from "@/lib/brain-local-branch-export";
import { SampleBrainLibrary } from "@/components/ui/SampleBrainLibrary";
import { useAuth } from "@/components/auth/AuthContext";
import { isOwnedLocalBrain } from "@/lib/local-record-policy";

export function Dashboard({
  initialAction = null,
}: {
  initialAction?: "wizard" | "interview" | "samples" | null;
}) {
  const routeSearch = useSearch();
  const { localBrains, brains: fallbackBrains, isLoading, saveBrainData, saveBrainDataBatch, deleteBrain, exportData, getBrainData, refresh } = useDatabase();
  const brains = localBrains ?? (Array.isArray(fallbackBrains) ? fallbackBrains : []);
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const [searchQuery, setSearchQuery] = useState("");
  
  // Modals & Drawers state
  const [selectedBrain, setSelectedBrain] = useState<Brain | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(() => initialAction === "wizard");
  const [isInterviewOpen, setIsInterviewOpen] = useState(() => initialAction === "interview");
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isEngineOpen, setIsEngineOpen] = useState(false);
  const [engineSnapshot, setEngineSnapshot] = useState<{ brainId: string; branchId: string; nodes: Node[]; rootNodeId: string | null } | null>(null);
  const [isSamplesOpen, setIsSamplesOpen] = useState(() => initialAction === "samples");
  
  // Forking state
  const [isForkOpen, setIsForkOpen] = useState(false);
  const [brainToFork, setBrainToFork] = useState<Brain | null>(null);
  const [forkTitle, setForkTitle] = useState("");
  // Fork guard — prevents duplicate forks on rapid double-click.
  const [isForking, setIsForking] = useState(false);

  // Onboarding sets this flag when a new user taps "Try a sample brain",
  // and CreateMenu dispatches deep links / events to open the wizard or interview.
  useEffect(() => {
    const activeSearch = routeSearch || window.location.search;
    let storedSampleRequest = false;
    try {
      storedSampleRequest = sessionStorage.getItem("brain-drain-open-sample") === "1";
      if (storedSampleRequest) sessionStorage.removeItem("brain-drain-open-sample");
    } catch {
      // The URL fallback below still works when storage is blocked.
    }
    const urlSampleRequested = new URLSearchParams(activeSearch).get("sample") === "1";
    if (storedSampleRequest || urlSampleRequested) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time external deep-link trigger, not a reactive derivation.
      setIsSamplesOpen(true);
      if (urlSampleRequested) {
        const url = new URL(window.location.href);
        url.searchParams.delete("sample");
        window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }
    // CreateMenu deep links: /library?create=brain opens the brain wizard,
    // /library?create=interview opens the expert-interview sidebar (phase 3,
    // release-gated). Two idempotent paths each: window event (already on
    // /library — wouter does not re-run effects for search-only changes) +
    // mount-time query check (navigated from another page).
    const consumeCreateParam = () => {
      if (window.location.search.includes("create=")) {
        window.history.replaceState({}, "", window.location.pathname);
      }
    };
    const openWizardFromMenu = () => {
      setIsWizardOpen(true);
      consumeCreateParam();
    };
    const openInterviewFromMenu = () => {
      setIsInterviewOpen(true);
      consumeCreateParam();
    };
    if (activeSearch.includes("create=brain")) {
      openWizardFromMenu();
    }
    if (activeSearch.includes("create=interview")) {
      openInterviewFromMenu();
    }
    window.addEventListener("bd:open-brain-wizard", openWizardFromMenu);
    window.addEventListener("bd:open-expert-interview", openInterviewFromMenu);
    return () => {
      window.removeEventListener("bd:open-brain-wizard", openWizardFromMenu);
      window.removeEventListener("bd:open-expert-interview", openInterviewFromMenu);
    };
  }, [routeSearch]);

  /**
   * BUG FIX (404-ish dead end): RuntimeEngine's "Open in editor" button sent
   * the user to `/library?brainId=<id>`, but nothing in the library read that
   * param — the click landed on the generic Brains grid with the brain
   * nowhere in sight, looking like a broken link. Open that brain's drawer
   * (or launch it if the brain has no nodes to edit) once data is loaded.
   */
  useEffect(() => {
    if (brains.length === 0) return;
    let targetId: string | null = null;
    try {
      targetId = new URLSearchParams(routeSearch || window.location.search).get("brainId");
    } catch {
      targetId = null;
    }
    if (!targetId) return;
    const match = brains.find((b) => b.id === targetId);
    // Consume the param either way so a stale id can't re-open later.
    window.history.replaceState({}, "", window.location.pathname);
    if (match) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot URL deep-link synchronization: this resolves an external browser URL into the selected library record.
      setSelectedBrain(match);
      setIsDrawerOpen(true);
    } else {
      toast({
        title: "Brain not found",
        description: "That brain isn't in your library on this device anymore.",
        variant: "destructive",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot deep-link consumption keyed on brains arriving or search changing; including toast would re-run on identity churn.
  }, [brains, routeSearch]);

  const filteredBrains = brains.filter(b => 
    (b.title || "").toLowerCase().includes((searchQuery || "").toLowerCase()) || 
    (b.category || "").toLowerCase().includes((searchQuery || "").toLowerCase())
  );

  // React Query scopes library records by owner. A drawer/runner selection is
  // local component state, though, so resolve it against the *current* owner's
  // result before rendering. This prevents a prior account's selection from
  // lingering after a sign-out/sign-in transition.
  const visibleSelectedBrain = selectedBrain && isOwnedLocalBrain(selectedBrain, ownerId)
    ? brains.find((brain) => brain.id === selectedBrain.id) ?? selectedBrain
    : null;
  const visibleBrainToFork = brainToFork
    ? brains.find((brain) => brain.id === brainToFork.id) ?? null
    : null;
  const visibleEngineSnapshot = visibleSelectedBrain?.localOwnerId === ownerId
    ? engineSnapshot
    : null;


  const handleCardClick = (brain: Brain) => {
    setSelectedBrain(brain);
    setIsDrawerOpen(true);
  };

  const launchEngine = (brain: Brain, snapshot?: { brainId: string; branchId: string; nodes: Node[]; rootNodeId: string | null }) => {
    if (!ownerId || brain.localOwnerId !== ownerId) {
      toast({
        title: "Local Brain unavailable",
        description: "Only a Brain owned by the active account can be run from this workspace.",
        variant: "destructive",
      });
      return;
    }
    setSelectedBrain(brain);
    setEngineSnapshot(snapshot ?? null);
    setIsEngineOpen(true);
    setIsDrawerOpen(false); // Close drawer behind it
  };

  const handleImportSave = async (data: BrainData[]) => {
    await saveBrainDataBatch(data);
  };

  const openForkDialog = (brain: Brain) => {
    setBrainToFork(brain);
    setForkTitle(brain.isTemplate ? `${brain.title} copy` : `Fork of ${brain.title}`);
    setIsForkOpen(true);
  };

  const handleSampleAdded = async (data: BrainData): Promise<BrainData> => {
    if (!ownerId) throw new Error("Sign in or continue as a guest before adding a sample.");
    await saveBrainData(data);
    toast({
      title: "Sample added",
      description: `"${data.brain.title}" is in your library. You can edit or run it anytime.`,
    });
    // The sample dialog may immediately run the copy before React Query's
    // invalidation returns. Return the same owner-bound projection that the
    // transaction persisted rather than the unowned template object.
    return { ...data, brain: { ...data.brain, localOwnerId: ownerId } };
  };

  const runBrain = (brain: Brain) => launchEngine(brain);

  const executeFork = async () => {
    if (!brainToFork || !visibleBrainToFork || !forkTitle || !ownerId) return;
    if (isForking) return; // guard against rapid double-click
    setIsForking(true);
    try {
      const data = await getBrainData(visibleBrainToFork.id);
      if (!data || data.brain.localOwnerId !== ownerId) {
        throw new Error("Only a Brain owned by the active account can be forked.");
      }
      const { brain } = data;
      // The brain-wide load includes every branch's copies. Fork only the default
      // branch; a Brain that has never had a branch keeps its unscoped nodes.
      const branches = await idb.getAllStrict<Branch>("branches");
      const main = branches.find((b) => b.brain_id === brain.id && b.isMain === true);
      const snapshot = main
        ? await idb.readLocalBrainBranchSnapshot<Brain, Branch, Node>(brain.id, main.id, ownerId)
        : null;
      const nodes = snapshot ? snapshot.nodes : data.nodes.filter((n) => !n.branch_id);
      const sourceRootId = snapshot ? snapshot.rootNodeId : brain.root_node_id;
      if (nodes.some((node) => node.localOwnerId !== ownerId || node.brain_id !== brain.id)) {
        throw new Error("The source Brain contains nodes outside the active account.");
      }

      const newBrainId = crypto.randomUUID();
      const {
        cloudRevision: _cloudRevision,
        isDevelopmentSample: _isDevSample,
        ...brainBase
      } = brain as Brain & { cloudRevision?: number; isDevelopmentSample?: boolean };
      const newBrain: Brain = {
        ...brainBase,
        id: newBrainId,
        root_node_id: sourceRootId ?? null,
        releaseImmutability: false,
        releasedFingerprint: undefined,
        title: forkTitle.trim(),
        description: `${brain.description || ""}\n\n[Forked from: ${brain.title}]`,
        repo_status: "private",
        ...(ownerId ? { localOwnerId: ownerId } : {}),
        created_at: Date.now(),
      };

      const idMap = new Map<string, string>();
      for (const n of nodes) {
        idMap.set(n.id, crypto.randomUUID());
      }

      const newNodes = nodes.map((n) => {
        const {
          branch_id: _branchId,
          forked_from_node_id: _forkedFrom,
          ...nodeBase
        } = n as Node & { branch_id?: string; forked_from_node_id?: string };
        return {
          ...nodeBase,
          id: idMap.get(n.id)!,
          brain_id: newBrainId,
          ...(ownerId ? { localOwnerId: ownerId } : {}),
          if_true_node_id: n.if_true_node_id ? idMap.get(n.if_true_node_id) || n.if_true_node_id : n.if_true_node_id,
          if_false_node_id: n.if_false_node_id ? idMap.get(n.if_false_node_id) || n.if_false_node_id : n.if_false_node_id,
        };
      });

      if (newBrain.root_node_id && idMap.has(newBrain.root_node_id)) {
        newBrain.root_node_id = idMap.get(newBrain.root_node_id)!;
      } else {
        // BUG FIX: the original root_node_id pointed to a node that doesn't
        // exist in this brain (deleted, or corrupted). Fall back to the first
        // question node, then the first node of any type, so the forked brain
        // is still runnable.
        newBrain.root_node_id =
          newNodes.find(n => n.node_type === "question")?.id ?? newNodes[0]?.id ?? null;
      }

      await saveBrainData({ brain: newBrain, nodes: newNodes });

      toast({ title: "Brain forked", description: "Brain forked and saved to your library." });
      setIsForkOpen(false);
      setBrainToFork(null);
    } catch (error) {
      toast({
        title: "Fork failed",
        description: error instanceof Error ? error.message : "Could not complete the fork.",
        variant: "destructive",
      });
    } finally {
      setIsForking(false);
    }
  };

  return (
    <div className="flex flex-col bg-background h-full w-full">
      <div className="p-4 border-b border-border/50 bg-card/50 flex flex-wrap justify-between items-center gap-3">
        <div className="relative basis-full sm:basis-0 flex-1 max-w-sm">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input 
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search brains..." 
            className="pl-9 h-9"
          />
        </div>
        <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
          <Button variant="ghost" size="sm" onClick={() => { if (!window.confirm("Export the active account's browser brains and nodes? Cloud data, other accounts' records, and other local stores are not included; this is not a complete backup.")) return; void exportData().catch(() => toast({ title: "Export failed", description: "Export could not be completed. Check your downloads before retrying.", variant: "destructive" })); }} title="Export local brains" aria-label="Export local brains">
            <Share className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setIsImportOpen(true)} title="Import" aria-label="Import brains">
            <Download className="w-4 h-4" />
          </Button>
          {env.features.demoContent && (
            <Button variant="outline" size="sm" onClick={() => setIsSamplesOpen(true)} className="gap-2">
              <PlayCircle className="w-4 h-4" /> Samples
            </Button>
          )}
          <Button size="sm" onClick={() => setIsWizardOpen(true)}>
            <Plus className="w-4 h-4 mr-2" /> New Brain
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center h-64">
            <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : (
          <>
            {filteredBrains.length === 0 ? (
              <div className="text-center py-20 border border-dashed border-border/50 rounded-[16px] bg-card/30">
                <Network className="w-12 h-12 text-muted-foreground/50 mx-auto mb-4" />
                {searchQuery ? (
                  <>
                    <h3 className="text-lg font-medium mb-1">No brains found</h3>
                    <p className="text-muted-foreground">Adjust your search or create a new expert system.</p>
                  </>
                ) : (
                  <>
                    <h3 className="text-lg font-medium mb-1">{env.features.demoContent ? "Start with a sample" : "No brains yet"}</h3>
                    <p className="text-muted-foreground max-w-sm mx-auto mb-6">
                      {env.features.demoContent
                        ? "Try a ready-made decision brain to see how it works, then fork and edit it into your own."
                        : "Build your first decision brain."}
                    </p>
                    <div className="flex items-center justify-center gap-3">
                      {env.features.demoContent && (
                        <Button onClick={() => setIsSamplesOpen(true)} className="gap-2">
                          <PlayCircle className="w-4 h-4" /> Try a sample
                        </Button>
                      )}
                      <Button variant="outline" onClick={() => setIsWizardOpen(true)} className="gap-2">
                        <Plus className="w-4 h-4" /> Build your own
                      </Button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              // Replaced framer-motion stagger-in with CSS animation. Each
              // card gets an incremental `animation-delay` so the stagger
              // effect is preserved. CSS animations run off the main thread
              // (compositor-only) so they don't jank the UI when many cards
              // mount at once. The `content-visibility: auto` + intrinsic
              // size hint remain so off-screen cards skip rendering.
              <div
                className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6"
              >
                {filteredBrains.map((brain, i) => (
                  <div
                    key={brain.id}
                    style={{
                      contentVisibility: 'auto',
                      containIntrinsicSize: '200px',
                      animation: 'brain-card-in 240ms cubic-bezier(0.2, 0.9, 0.3, 1) both',
                      animationDelay: `${Math.min(i, 12) * 40}ms`,
                    }}
                  >
                    <BrainCard
                      brain={brain}
                      onClick={() => handleCardClick(brain)}
                      onFork={openForkDialog}
                      onUpdated={refresh}
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <BrainDrawer 
        brain={visibleSelectedBrain}
        isOpen={isDrawerOpen && Boolean(visibleSelectedBrain)}
        onClose={() => setIsDrawerOpen(false)}
        onLaunch={launchEngine}
        onDelete={deleteBrain}
        onUpdated={refresh}
        onFork={(b) => { setIsDrawerOpen(false); openForkDialog(b); }}
        onExport={(b, snapshot) => {
          if (!ownerId) {
            toast({ title: "Sign in first", description: "A local Brain export requires an account owner.", variant: "destructive" });
            return;
          }
          if (!snapshot || snapshot.brainId !== b.id || snapshot.branch.brain_id !== b.id) {
            toast({ title: "Select a local branch", description: "Open an owner-controlled local branch before exporting it.", variant: "destructive" });
            return;
          }
          if (!window.confirm("Export only the selected local branch as an independent Brain? Other branches and cloud data are excluded.")) return;
          collectLocalBrainExport(b.id, ownerId).then(exportObj => {
            const ownedNodes = new Set(exportObj.nodes.map((node) => node.id));
            if (snapshot.nodes.some((node) => !ownedNodes.has(node.id))) {
              throw new Error("The selected branch changed or contains a node that is not part of this account's local Brain.");
            }
            const portable = createLocalBrainBranchExport(
              exportObj.brains[0],
              snapshot.nodes,
              ownerId,
              snapshot.rootNodeId,
              snapshot.branch,
            );
            const blob = new Blob([JSON.stringify(portable, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${(b.title || "brain").replace(/\s+/g, '-').toLowerCase()}-${snapshot.branchId.replace(/[^a-zA-Z0-9_-]/g, "-")}-export.json`;
            a.click();
            URL.revokeObjectURL(url);
          }).catch((error) => {
            toast({ title: "Export failed", description: error instanceof Error ? error.message : "Could not read the selected local branch.", variant: "destructive" });
          });
        }}
      />

      <WizardModal
        isOpen={isWizardOpen}
        onClose={() => setIsWizardOpen(false)}
        onSave={saveBrainData}
      />

      {/* Phase-3 interview sidebar — only renders while the source gate is on. */}
      <ExpertInterviewSidebar
        isOpen={isInterviewOpen}
        onClose={() => setIsInterviewOpen(false)}
        ownerId={ownerId}
        onSave={saveBrainData}
      />

      <ImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        onImport={handleImportSave}
      />

      <SampleBrainLibrary
        open={isSamplesOpen}
        onOpenChange={setIsSamplesOpen}
        onSampleAdded={handleSampleAdded}
        onRunBrain={runBrain}
      />

      <RuntimeEngine
        brain={visibleSelectedBrain}
        isOpen={isEngineOpen && Boolean(visibleSelectedBrain)}
        snapshot={visibleEngineSnapshot}
        onClose={() => { setIsEngineOpen(false); setEngineSnapshot(null); }}
      />

      <Dialog open={isForkOpen && Boolean(visibleBrainToFork)} onOpenChange={setIsForkOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{brainToFork?.isTemplate ? "Use template" : "Fork Brain"}</DialogTitle>
            <DialogDescription>
              {brainToFork?.isTemplate
                ? "Creates a new Brain you own with this template's nodes and structure."
                : "Create a copy of this brain in your library to modify."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">New Title</label>
              <Input value={forkTitle} onChange={e => setForkTitle(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsForkOpen(false)}>Cancel</Button>
            <Button onClick={executeFork} disabled={isForking || !forkTitle}>
              {isForking ? "Working…" : brainToFork?.isTemplate ? "Create from template" : "Fork Brain"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
