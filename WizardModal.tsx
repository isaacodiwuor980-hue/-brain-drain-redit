import { useState, useEffect } from "react";
import { Brain, Node, BrainData } from "@/lib/types";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NodeEditor } from "./NodeEditor";
import { BrainCircuit, GitMerge } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface WizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (data: BrainData) => Promise<void>;
  initialTitle?: string;
  initialDescription?: string;
  initialBrainType?: "knowledge" | "method" | "project" | "decision";
}

export function WizardModal({
  isOpen,
  onClose,
  onSave,
  initialTitle,
  initialDescription,
  initialBrainType,
}: WizardModalProps) {
  const [step, setStep] = useState(1);
  const { toast } = useToast();

  const [title, setTitle] = useState(initialTitle ?? "");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState(initialDescription ?? "");
  const [brainType, setBrainType] = useState<"knowledge" | "method" | "project" | "decision">(
    initialBrainType ?? "knowledge",
  );
  const [summary, setSummary] = useState("");

  const [nodes, setNodes] = useState<Node[]>([]);
  const [rootNodeId, setRootNodeId] = useState<string | null>(null);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);

  const isDirty =
    title.trim() !== "" ||
    category.trim() !== "" ||
    description.trim() !== "" ||
    summary.trim() !== "" ||
    nodes.length > 0;

  useEffect(() => {
    if (isOpen && isDirty) {
      window.__isAppDirty = true;
    } else {
      window.__isAppDirty = false;
    }
    return () => {
      window.__isAppDirty = false;
    };
  }, [isOpen, isDirty]);

  const resetState = () => {
    setStep(1);
    setTitle("");
    setCategory("");
    setDescription("");
    setBrainType("knowledge");
    setSummary("");
    setNodes([]);
    setRootNodeId(null);
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const attemptClose = () => {
    if (isDirty) {
      setShowCloseConfirm(true);
    } else {
      handleClose();
    }
  };

  const handleNext = () => {
    if (step === 1 && !title.trim()) {
      toast({ title: "Title required", description: "Give your brain a name before continuing.", variant: "destructive" });
      return;
    }
    setStep(s => s + 1);
  };

  const handleBack = () => setStep(s => s - 1);

  const [isSaving, setIsSaving] = useState(false);

  const handleSave = async () => {
    if (!title.trim()) {
      toast({ title: "Validation Error", description: "Brain title is required.", variant: "destructive" });
      setStep(1);
      return;
    }
    if (nodes.length === 0) {
      toast({ title: "Validation Error", description: "Add at least one node.", variant: "destructive" });
      return;
    }

    setIsSaving(true);

    const brainId = crypto.randomUUID();
    // BUG FIX: ensure the root node actually exists in the nodes array.
    // Previously, if the user deleted the root node but didn't set a new
    // one, rootNodeId could point to a non-existent ID → the engine would
    // halt on run. Now we fall back to the first question node, then the
    // first node of any type.
    const effectiveRoot =
      rootNodeId && nodes.some(n => n.id === rootNodeId)
        ? rootNodeId
        : nodes.find(n => n.node_type === "question")?.id ?? nodes[0].id;
    const finalNodes = nodes.map(n => ({ ...n, brain_id: brainId }));

    const brain: Brain = {
      id: brainId,
      title: title.trim(),
      category,
      description,
      created_at: Date.now(),
      root_node_id: effectiveRoot,
      repo_status: "private", // Local Brain — private by default
      brain_type: brainType,
      summary: summary.trim() || undefined,
    };

    try {
      await onSave({ brain, nodes: finalNodes });
      toast({ title: "Brain Saved", description: "Successfully encoded into system memory." });
      handleClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      toast({ title: "Save Failed", description: message || "Could not save to IndexedDB.", variant: "destructive" });
    } finally {
      setIsSaving(false);
    }
  };

  const steps = [
    { num: 1, label: "Basics", icon: BrainCircuit },
    { num: 2, label: "Questions", icon: GitMerge }
  ];

  return (
    <>
    <Dialog open={isOpen} onOpenChange={(open) => !open && attemptClose()}>
      <DialogContent className="max-w-4xl max-h-[90vh] bg-card border-border/50 flex flex-col p-0 overflow-hidden gap-0">

        {/* Step tabs */}
        <div className="flex border-b border-border/50 shrink-0">
          {steps.map(s => {
            const Icon = s.icon;
            const active = step === s.num;
            const past = step > s.num;
            return (
              <button
                key={s.num}
                onClick={() => past && setStep(s.num)}
                className={`flex-1 flex items-center justify-center p-4 gap-2 text-sm font-mono tracking-wide transition-colors
                  ${active
                    ? "bg-primary/10 text-primary border-b-2 border-primary"
                    : past
                      ? "text-foreground cursor-pointer hover:bg-muted/50"
                      : "text-muted-foreground cursor-default"}`}
              >
                <Icon className="w-4 h-4" />
                <span className="hidden sm:inline">Step {s.num}: {s.label}</span>
                <span className="sm:hidden">{s.num}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">

          {/* ── Step 1: Domain Definition ── */}
          {step === 1 && (
            <div className="space-y-5 max-w-2xl mx-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-sm font-medium text-foreground">
                    Brain title
                  </Label>
                  <Input
                    data-testid="input-brain-title"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder="e.g., Which laptop should I buy?"
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-medium text-foreground">
                    Tags (comma separated)
                  </Label>
                  <Input
                    data-testid="input-brain-category"
                    value={category}
                    onChange={e => setCategory(e.target.value)}
                    placeholder="Shopping, Decisions, Tech"
                    className="h-11"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-medium text-foreground">
                  What does this brain help decide?
                </Label>
                <Textarea
                  data-testid="textarea-brain-description"
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  placeholder="A short, plain-language summary of the decision this brain helps people make."
                  className="min-h-[120px]"
                />
              </div>

              {/* Brain type + summary — compact, additive */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-sm font-medium text-foreground">Brain type</Label>
                  <Select value={brainType} onValueChange={(v: "knowledge" | "method" | "project" | "decision") => setBrainType(v)}>
                    <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="knowledge">Knowledge — concepts, explanations, lessons</SelectItem>
                      <SelectItem value="method">Method — repeatable steps, inputs, results</SelectItem>
                      <SelectItem value="project">Project — plans, alternatives, progress</SelectItem>
                      <SelectItem value="decision">Decision — choices, trade-offs, outcomes</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-medium text-foreground">Short summary (optional)</Label>
                  <Input
                    value={summary}
                    onChange={e => setSummary(e.target.value)}
                    placeholder="One-line summary for compact view"
                    className="h-11"
                  />
                </div>
              </div>
            </div>
          )}

          {/* ── Step 2: Logic Couplet Mapping ── */}
          {step === 2 && (
            <NodeEditor
              nodes={nodes}
              setNodes={setNodes}
              rootNodeId={rootNodeId}
              setRootNodeId={setRootNodeId}
              brainId="temp"
            />
          )}
        </div>

        {/* Footer */}
        <DialogFooter className="p-4 border-t border-border/50 flex justify-between sm:justify-between items-center bg-card/50 shrink-0">
          <Button variant="ghost" onClick={attemptClose} className="text-muted-foreground">
            Cancel
          </Button>
          <div className="flex gap-2">
            {step > 1 && (
              <Button variant="outline" onClick={handleBack} data-testid="button-wizard-back">
                Back
              </Button>
            )}
            {step < 2 ? (
              <Button onClick={handleNext} data-testid="button-wizard-next">
                Next Step
              </Button>
            ) : (
              <Button
                onClick={handleSave}
                disabled={isSaving}
                className="bg-primary text-primary-foreground shadow-primary/20 shadow-lg"
                data-testid="button-wizard-save"
              >
                {isSaving ? "⏳ Saving..." : "Digest & Sync Brain to Post"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Close Confirmation Modal */}
    <AlertDialog open={showCloseConfirm} onOpenChange={setShowCloseConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard Unsaved Changes?</AlertDialogTitle>
          <AlertDialogDescription>
            You have unsaved edits in this brain creation wizard. Closing now will permanently discard your configured logic nodes.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setShowCloseConfirm(false)}>Keep Editing</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            setShowCloseConfirm(false);
            handleClose();
          }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
            Discard Changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
  );
}
