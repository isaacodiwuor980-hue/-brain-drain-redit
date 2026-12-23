import { useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import {
  GitBranch,
  Plus,
  Trash2,
  Search,
  MoreHorizontal,
  Edit2,
  Shield,
  GitMerge,
  GitCompare,
  Clock,
  Tag,
} from "lucide-react";
import { Branch } from "@/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";

interface BranchManagerSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  brainId: string;
  branches: Branch[];
  activeBranch: string;
  onSwitchBranch: (branchId: string) => void;
  onCreateBranch: (name: string) => Promise<void> | void;
  onDeleteBranch: (branchId: string) => Promise<void> | void;
  onRenameBranch: (branchId: string, name: string) => Promise<void> | void;
  /** Task 10: create a tag on a branch. */
  onCreateTag?: (branchId: string, tag: string) => Promise<void> | void;
  /** Read-only diff of this branch against the Brain's main branch. */
  onCompareBranch?: (branchId: string) => Promise<{
    added: string[];
    changed: string[];
    onlyOnTarget: string[];
  }>;
  /**
   * Merge this branch into main. Resolves with `conflicts` when the merge refused
   * to write; nothing is changed in that case.
   */
  onMergeBranch?: (branchId: string) => Promise<{
    status: "merged" | "conflicts";
    summary: { added: number; updated: number; unchanged: number; keptFromMain: number };
    conflicts: Array<{ kind: string; nodeId: string; detail: string }>;
  }>;
}

export function BranchManagerSidebar({
  isOpen,
  onClose,
  branches,
  activeBranch,
  onSwitchBranch,
  onCreateBranch,
  onDeleteBranch,
  onRenameBranch,
  onCreateTag,
  onCompareBranch,
  onMergeBranch,
}: BranchManagerSidebarProps) {
  const [newBranchName, setNewBranchName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  // Task 10: tag dialog state
  const [tagBranch, setTagBranch] = useState<Branch | null>(null);
  const [tagValue, setTagValue] = useState("");
  // Review & merge state: one dialog shows the diff, then the merge outcome.
  const [reviewBranch, setReviewBranch] = useState<Branch | null>(null);
  const [reviewDiff, setReviewDiff] = useState<{
    added: string[];
    changed: string[];
    onlyOnTarget: string[];
  } | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [mergeResult, setMergeResult] = useState<{
    status: "merged" | "conflicts";
    summary: { added: number; updated: number; unchanged: number; keptFromMain: number };
    conflicts: Array<{ kind: string; nodeId: string; detail: string }>;
  } | null>(null);
  const { toast } = useToast();

  const openReview = async (branch: Branch) => {
    setReviewBranch(branch);
    setMergeResult(null);
    setReviewDiff(null);
    if (!onCompareBranch) return;
    setReviewBusy(true);
    try {
      setReviewDiff(await onCompareBranch(branch.id));
    } catch (error) {
      toast({
        title: "Couldn't compare this branch",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  const handleMerge = async () => {
    if (!reviewBranch || !onMergeBranch || reviewBusy) return;
    setReviewBusy(true);
    try {
      const result = await onMergeBranch(reviewBranch.id);
      setMergeResult(result);
      if (result.status === "merged") {
        toast({
          title: "Branch merged into main",
          description: `${result.summary.updated} updated, ${result.summary.added} added. Local only.`,
        });
      } else {
        toast({
          title: "Merge stopped: conflicts",
          description: "Nothing was written. Resolve the listed conflicts and merge again.",
          variant: "destructive",
        });
      }
    } catch (error) {
      toast({
        title: "Couldn't merge this branch",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  const handleCreate = async () => {
    if (!newBranchName.trim()) {
      toast({
        title: "Error",
        description: "Branch name cannot be empty.",
        variant: "destructive",
      });
      return;
    }
    try {
      await onCreateBranch(newBranchName);
      setNewBranchName("");
      setIsCreating(false);
      toast({
        title: "Branch Created",
        description: `Created local branch: ${newBranchName.trim()}`,
      });
    } catch (error) {
      toast({
        title: "Couldn't create branch",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleDelete = async (branch: Branch) => {
    if (branch.name === activeBranch) {
      toast({
        title: "Error",
        description: "Cannot delete the active branch.",
        variant: "destructive",
      });
      return;
    }
    if (branch.isMain) {
      toast({
        title: "Error",
        description: "Cannot delete the main branch.",
        variant: "destructive",
      });
      return;
    }
    try {
      await onDeleteBranch(branch.id);
      toast({ title: "Branch Deleted", description: `Deleted local branch: ${branch.name}` });
    } catch (error) {
      toast({
        title: "Couldn't delete branch",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleRename = async (branch: Branch, name: string) => {
    try {
      await onRenameBranch(branch.id, name);
      toast({ title: "Branch renamed", description: `Renamed local branch to ${name.trim()}.` });
    } catch (error) {
      toast({
        title: "Couldn't rename branch",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  // Task 10: create a tag on a branch.
  const handleCreateTag = async () => {
    if (!tagBranch || !tagValue.trim() || !onCreateTag) return;
    try {
      await onCreateTag(tagBranch.id, tagValue.trim());
      toast({
        title: "Tag created",
        description: `Tagged "${tagBranch.name}" as ${tagValue.trim()}`,
      });
      setTagBranch(null);
      setTagValue("");
    } catch (error) {
      toast({
        title: "Couldn't create tag",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const filteredBranches = branches.filter((b) =>
    b.name.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  return (
    <Sheet open={isOpen} onOpenChange={onClose}>
      <SheetContent side="right" className="w-[400px] sm:w-[600px] flex flex-col p-6 pr-8">
        <SheetHeader className="mb-6">
          <SheetTitle className="flex items-center gap-2">
            <GitBranch className="w-5 h-5 text-primary" /> Branch Management
          </SheetTitle>
          <SheetDescription>
            Manage device-local working branches. Each branch has its own saved node snapshot and
            root; shared commits, expert reviews and cloud merges remain separate owner-controlled
            workflows.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto space-y-6">
          <div className="rounded-xl border border-border/60 bg-muted/20 p-3 text-xs text-muted-foreground">
            Branches created here are saved in this browser only. They do not grant an expert access
            to your Brain or change the main version.
          </div>
          <div className="flex gap-2 items-center">
            <div className="relative flex-1">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search branches..."
                className="pl-8"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <Button onClick={() => setIsCreating(!isCreating)}>
              <Plus className="w-4 h-4 mr-2" /> New Branch
            </Button>
          </div>

          {isCreating && (
            <div className="bg-muted/30 p-4 border rounded-[16px] space-y-3">
              <Input
                placeholder="e.g., feature/advanced-logic"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreate();
                  if (e.key === "Escape") setIsCreating(false);
                }}
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setIsCreating(false)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={handleCreate}>
                  Create Branch
                </Button>
              </div>
            </div>
          )}

          <Tabs defaultValue="all" className="w-full">
            <TabsList className="w-full justify-start rounded-none border-b bg-transparent p-0 mb-4 h-auto">
              <TabsTrigger
                value="all"
                className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary pb-2 px-4 font-semibold"
              >
                All Branches
              </TabsTrigger>
              <TabsTrigger
                value="recent"
                className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary pb-2 px-4 font-semibold"
              >
                Recent
              </TabsTrigger>
              <TabsTrigger
                value="active"
                className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary pb-2 px-4 font-semibold"
              >
                Active
              </TabsTrigger>
            </TabsList>

            <TabsContent value="all" className="space-y-3 mt-0">
              {filteredBranches.map((branch) => {
                const isActive = branch.name === activeBranch;
                return (
                  <div
                    key={branch.id}
                    className={`flex flex-col p-4 border rounded-[16px] transition-colors ${
                      isActive ? "bg-primary/5 border-primary/30" : "bg-card hover:bg-muted/30"
                    }`}
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-start gap-3">
                        <div
                          className={`p-2 rounded-full mt-1 ${isActive ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"}`}
                        >
                          <GitBranch className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            <span className="font-semibold text-base">{branch.name}</span>
                            {branch.isMain && (
                              <Badge variant="secondary" className="text-[10px] h-5">
                                Default
                              </Badge>
                            )}
                            {isActive && (
                              <Badge className="text-[10px] h-5 bg-emerald-500 hover:bg-emerald-600">
                                Active
                              </Badge>
                            )}
                            <Badge variant="outline" className="text-[10px] h-5 gap-1">
                              Local only
                            </Badge>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Clock className="w-3 h-3" />
                            Created {new Date(branch.created_at).toLocaleDateString()}
                          </div>
                          {/* Task 10: display tags */}
                          {branch.tags && branch.tags.length > 0 && (
                            <div className="flex items-center gap-1 flex-wrap mt-1.5">
                              <Tag className="w-3 h-3 text-muted-foreground" />
                              {branch.tags.map((t) => (
                                <Badge
                                  key={t}
                                  variant="outline"
                                  className="text-[10px] h-5 gap-1 font-mono"
                                >
                                  {t}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {!isActive && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              onSwitchBranch(branch.id);
                              toast({
                                title: "Branch Switched",
                                description: `Now working on: ${branch.name}`,
                              });
                            }}
                          >
                            Switch
                          </Button>
                        )}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label="Branch options"
                              className="h-8 w-8"
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            {/* Task 10: Create tag action */}
                            {onCreateTag && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setTagBranch(branch);
                                  setTagValue("");
                                }}
                              >
                                <Tag className="w-4 h-4 mr-2" /> Create tag
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              onClick={() => {
                                const newName = prompt("Enter new branch name:", branch.name);
                                if (newName && newName.trim() && newName.trim() !== branch.name) {
                                  void handleRename(branch, newName);
                                }
                              }}
                            >
                              <Edit2 className="w-4 h-4 mr-2" /> Rename
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={!onCompareBranch || branch.isMain}
                              onClick={() => void openReview(branch)}
                            >
                              <GitCompare className="w-4 h-4 mr-2" /> Review &amp; merge into main
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem disabled>
                              <Shield className="w-4 h-4 mr-2" /> Server protection not connected
                            </DropdownMenuItem>
                            {!branch.isMain && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                                  onClick={() => handleDelete(branch)}
                                >
                                  <Trash2 className="w-4 h-4 mr-2" /> Delete Branch
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  </div>
                );
              })}
              {filteredBranches.length === 0 && (
                <div className="text-center p-8 text-muted-foreground border border-dashed rounded-[16px]">
                  No branches found matching your search.
                </div>
              )}
            </TabsContent>

            <TabsContent value="recent" className="space-y-2 mt-0">
              {[...branches]
                .sort((a, b) => b.created_at - a.created_at)
                .slice(0, 10)
                .map((branch) => (
                  <div
                    key={branch.id}
                    className="flex items-center justify-between rounded-lg border p-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{branch.name}</p>
                      <p className="text-xs text-muted-foreground">
                        Local · {new Date(branch.created_at).toLocaleDateString()}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={branch.name === activeBranch}
                      onClick={() => onSwitchBranch(branch.id)}
                    >
                      {branch.name === activeBranch ? "Active" : "Switch"}
                    </Button>
                  </div>
                ))}
              {branches.length === 0 && (
                <div className="text-center p-8 text-muted-foreground text-sm border rounded-[16px]">
                  No local branches yet.
                </div>
              )}
            </TabsContent>

            <TabsContent value="active" className="space-y-2 mt-0">
              {branches
                .filter((branch) => branch.name === activeBranch)
                .map((branch) => (
                  <div
                    key={branch.id}
                    className="rounded-lg border border-primary/30 bg-primary/5 p-3"
                  >
                    <div className="flex items-center gap-2">
                      <GitBranch className="h-4 w-4 text-primary" />
                      <span className="text-sm font-medium">{branch.name}</span>
                      <Badge variant="secondary">Active on this device</Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      This is the active local working branch, not a shared team branch.
                    </p>
                  </div>
                ))}
              {branches.every((branch) => branch.name !== activeBranch) && (
                <div className="text-center p-8 text-muted-foreground text-sm border rounded-[16px]">
                  No active local branch is selected.
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </SheetContent>

      {/* Review & merge dialog */}
      <Dialog
        open={!!reviewBranch}
        onOpenChange={(open) => {
          if (!open) {
            setReviewBranch(null);
            setReviewDiff(null);
            setMergeResult(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <GitMerge className="w-4 h-4" /> Merge {reviewBranch?.name} into main
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-sm">
            <p className="text-muted-foreground">
              This merges the branch's saved snapshot into this Brain's main branch on this device.
              Nothing is sent to a server or shared with anyone.
            </p>

            {reviewBusy && !mergeResult && (
              <p className="text-xs text-muted-foreground">Reading the branches…</p>
            )}

            {reviewDiff && !mergeResult && (
              <ul className="space-y-1 text-xs">
                <li>{reviewDiff.changed.length} changed on this branch</li>
                <li>{reviewDiff.added.length} added on this branch</li>
                <li>{reviewDiff.onlyOnTarget.length} exist only on main (these are kept)</li>
              </ul>
            )}

            {mergeResult?.status === "merged" && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">
                Merged. {mergeResult.summary.updated} updated, {mergeResult.summary.added} added,{" "}
                {mergeResult.summary.unchanged} unchanged.
              </p>
            )}

            {mergeResult?.status === "conflicts" && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-destructive">
                  Nothing was written. {mergeResult.conflicts.length} conflict
                  {mergeResult.conflicts.length === 1 ? "" : "s"} need review:
                </p>
                <ul className="space-y-1 text-xs text-muted-foreground max-h-40 overflow-y-auto">
                  {mergeResult.conflicts.map((conflict) => (
                    <li key={`${conflict.kind}-${conflict.nodeId}`}>
                      <span className="font-mono">{conflict.kind}</span> · {conflict.nodeId} —{" "}
                      {conflict.detail}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-[11px] text-muted-foreground">
              Deletions are not merged: a node missing from the branch cannot be told apart from one
              main gained after the fork, so main-only nodes are always kept.
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReviewBranch(null)}>
              Close
            </Button>
            <Button
              onClick={handleMerge}
              disabled={reviewBusy || !onMergeBranch || mergeResult?.status === "merged"}
            >
              {reviewBusy ? "Merging…" : "Merge into main"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Task 10: Create tag dialog */}
      <Dialog
        open={!!tagBranch}
        onOpenChange={(open) => {
          if (!open) {
            setTagBranch(null);
            setTagValue("");
          }
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Tag className="w-4 h-4" /> Create tag
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">
              Tagging <span className="font-semibold text-foreground">{tagBranch?.name}</span>. Tags
              mark a specific point in the branch's history (e.g. "v1.0", "stable",
              "review-passed").
            </p>
            <Input
              placeholder="e.g. v1.0.0"
              value={tagValue}
              onChange={(e) => setTagValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleCreateTag();
                }
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setTagBranch(null);
                setTagValue("");
              }}
            >
              Cancel
            </Button>
            <Button onClick={handleCreateTag} disabled={!tagValue.trim()}>
              Create tag
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Sheet>
  );
}
