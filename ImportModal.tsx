import { useEffect, useState, useRef } from "react";
import { Brain, Node, BrainData } from "@/lib/types";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { UploadCloud, FileJson, CheckSquare, Square, AlertTriangle } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { ScrollArea } from "@/components/ui/scroll-area";
import { idb } from "@/lib/db";
import { useAuth } from "@/components/auth/AuthContext";
import { isOwnedLocalBrain, type StoredBrain } from "@/lib/local-record-policy";
import { assertImportFileSize, validateBrainImport } from "@/lib/brain-import";
import { mainBranchNodes } from "@/lib/brain-main-nodes";

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImport: (data: BrainData[]) => Promise<void>;
}

async function assertImportBrainsAvailable(brains: Brain[], ownerId: string | null): Promise<Set<string>> {
  if (!ownerId) throw new Error("Sign in or continue as a guest before importing a Brain.");
  const existingIds = new Set<string>();
  for (const brain of brains) {
    const existing = await idb.getStrict<StoredBrain>("brains", brain.id);
    if (!existing) continue;
    if (!isOwnedLocalBrain(existing, ownerId)) {
      throw new Error("This file contains a Brain ID that is not available to the active account. No records were imported.");
    }
    existingIds.add(brain.id);
  }
  return existingIds;
}

export function ImportModal({ isOpen, onClose, onImport }: ImportModalProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const ownerIdRef = useRef(ownerId);
  const importInFlightRef = useRef(false);
  const previewOwnerIdRef = useRef<string | null>(null);
  const fileReadGenerationRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ownerIdRef.current = ownerId;
  }, [ownerId]);
  
  const [parsedData, setParsedData] = useState<{ brains: Brain[]; nodes: Node[] } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [existingIds, setExistingIds] = useState<Set<string>>(new Set());
  const [isImporting, setIsImporting] = useState(false);

  const clearPreview = () => {
    fileReadGenerationRef.current += 1;
    previewOwnerIdRef.current = null;
    setParsedData(null);
    setSelectedIds(new Set());
    setExistingIds(new Set());
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const requestedOwnerId = ownerId;
    const readGeneration = ++fileReadGenerationRef.current;
    previewOwnerIdRef.current = null;
    try {
      assertImportFileSize(file.size);
    } catch (error) {
      toast({ title: "File too large", description: error instanceof Error ? error.message : "Choose a smaller export file.", variant: "destructive" });
      return;
    }

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        // Validate the complete portable shape before checking or writing any rows.
        const validated = validateBrainImport(json);
        const eIds = await assertImportBrainsAvailable(validated.brains, requestedOwnerId);
        if (readGeneration !== fileReadGenerationRef.current) return;
        if (ownerIdRef.current !== requestedOwnerId) {
          throw new Error("The active account changed while the import file was being checked. Please choose the file again.");
        }
        previewOwnerIdRef.current = requestedOwnerId;
        setExistingIds(eIds);
        setParsedData(validated);
        // By default, don't check already existing brains
        const toSelect = validated.brains.map((b: Brain) => b.id).filter((id: string) => !eIds.has(id));
        setSelectedIds(new Set(toSelect));
      } catch (error) {
        if (readGeneration !== fileReadGenerationRef.current) return;
        const detail = error instanceof Error ? error.message : "Failed to read the JSON file.";
        const blocked = error instanceof Error && /not available|Sign in or continue as a guest/.test(error.message);
        const message = error instanceof SyntaxError
          ? detail
          : `${detail} Only valid MindSpool Brain data can be imported.`;
        toast({
          title: blocked ? "Import Blocked" : error instanceof SyntaxError ? "Parse Error" : "Invalid Format",
          description: blocked ? detail : message,
          variant: "destructive",
        });
      }
    };
    reader.readAsText(file);
    e.target.value = ''; // reset
  };

  const toggleSelectAll = () => {
    if (!parsedData) return;
    if (selectedIds.size === parsedData.brains.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(parsedData.brains.map(b => b.id)));
    }
  };

  const toggleBrain = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImport = async () => {
    if (!parsedData || selectedIds.size === 0) return;
    // The ref is updated synchronously; the state flag only controls rendering.
    // Two clicks in the same tick therefore cannot both start an import.
    if (importInFlightRef.current) return;
    const requestedOwnerId = ownerId;
    if (previewOwnerIdRef.current !== requestedOwnerId) {
      toast({
        title: "Import Failed",
        description: "The active account changed after the file preview. Choose the file again. No import was started.",
        variant: "destructive",
      });
      clearPreview();
      return;
    }
    importInFlightRef.current = true;
    setIsImporting(true);

    try {
      const selectedBrains = parsedData.brains.filter(b => selectedIds.has(b.id));
      // File selection is only a preview. Recheck every cached Brain immediately
      // before writing so a collision or account switch cannot bypass the gate.
      const latestExistingIds = await assertImportBrainsAvailable(parsedData.brains, requestedOwnerId);
      if (ownerIdRef.current !== requestedOwnerId) {
        throw new Error("The active account changed before the import could be written. No import was started.");
      }
      if (previewOwnerIdRef.current !== requestedOwnerId) {
        throw new Error("The import preview changed before it could be written. No import was started.");
      }
      setExistingIds(latestExistingIds);

      const brainsToImport: BrainData[] = selectedBrains.map((b) => {
        const newBrainId = crypto.randomUUID();
        // Only the default line: other branches must not leak into the copy.
        const sourceNodes = mainBranchNodes(b, parsedData.nodes);
        const idMap = new Map<string, string>();
        for (const n of sourceNodes) {
          idMap.set(n.id, crypto.randomUUID());
        }
        const newNodes: Node[] = sourceNodes.map((n) => {
          const {
            branch_id: _branchId,
            forked_from_node_id: _forkedFrom,
            isDevelopmentSample: _nodeDevSample,
            localOwnerId: _nodeOwnerId,
            ...nodeBase
          } = n as Node & {
            branch_id?: string;
            forked_from_node_id?: string;
            isDevelopmentSample?: boolean;
          };
          return {
            ...nodeBase,
            id: idMap.get(n.id)!,
            brain_id: newBrainId,
            if_true_node_id: n.if_true_node_id ? idMap.get(n.if_true_node_id) ?? null : null,
            if_false_node_id: n.if_false_node_id ? idMap.get(n.if_false_node_id) ?? null : null,
          };
        });
        const {
          cloudRevision: _cloudRevision,
          isDevelopmentSample: _isDevSample,
          localOwnerId: _localOwnerId,
          __cloudMetadataOnly: _cloudStub,
          ...brainBase
        } = b as Brain & {
          cloudRevision?: number;
          isDevelopmentSample?: boolean;
          __cloudMetadataOnly?: boolean;
        };
        const mappedRoot = brainBase.root_node_id ? idMap.get(brainBase.root_node_id) : undefined;
        const newBrain: Brain = {
          ...brainBase,
          id: newBrainId,
          created_at: Date.now(),
          repo_status: "private",
          root_node_id: mappedRoot ?? newNodes.find((n) => n.node_type === "question")?.id ?? newNodes[0]?.id ?? null,
        };
        return { brain: newBrain, nodes: newNodes };
      });

      await onImport(brainsToImport);
      if (ownerIdRef.current !== requestedOwnerId) {
        throw new Error("The active account changed during import; the result may be uncertain.");
      }
      toast({ title: "Import Successful", description: `Digested ${brainsToImport.length} brains into the system.` });
      clearPreview();
      onClose();
    } catch (error) {
      toast({
        title: "Import Failed",
        description: error instanceof Error ? error.message : "An error occurred writing to the database.",
        variant: "destructive",
      });
    } finally {
      importInFlightRef.current = false;
      setIsImporting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => {
      if (!open) {
        clearPreview();
        onClose();
      }
    }}>
      <DialogContent className="sm:max-w-xl bg-card border-border/50 text-foreground">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UploadCloud className="w-5 h-5 text-primary" />
            Receive Data Package
          </DialogTitle>
          <DialogDescription>
            Import a serialized JSON export to digest new brains into your local system.
          </DialogDescription>
        </DialogHeader>

        {!parsedData ? (
          <>
            <button
              type="button"
              className="w-full py-12 flex flex-col items-center justify-center border-2 border-dashed border-border/50 rounded-[16px] bg-background/50 hover:bg-muted/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => fileInputRef.current?.click()}
            >
              <FileJson className="w-12 h-12 text-muted-foreground mb-4" />
              <h3 className="text-lg font-medium text-foreground mb-1">Select JSON File</h3>
              <p className="text-sm text-muted-foreground">Click to browse your file system</p>
            </button>
            <input type="file" accept=".json,application/json" className="hidden" ref={fileInputRef} onChange={handleFileSelect} />
          </>
        ) : (
          <div className="space-y-4">
            <div className="flex justify-between items-center p-3 bg-muted/20 rounded-md border border-border/50">
              <span className="text-sm font-mono text-muted-foreground">Found {parsedData.brains.length} brains</span>
              <Button variant="ghost" size="sm" onClick={toggleSelectAll} className="h-8 px-2 font-mono text-xs">
                {selectedIds.size === parsedData.brains.length ? (
                  <><Square className="w-4 h-4 mr-2" /> Deselect All</>
                ) : (
                  <><CheckSquare className="w-4 h-4 mr-2" /> Select All</>
                )}
              </Button>
            </div>
            
            <ScrollArea className="h-64 border border-border/50 rounded-md bg-background/50">
              <div className="p-2 space-y-1">
                {parsedData.brains.map((brain) => {
                  const nodeCount = parsedData.nodes.filter(n => n.brain_id === brain.id).length;
                  const isExisting = existingIds.has(brain.id);
                  const checkboxId = `import-brain-${brain.id}`;
                  return (
                    <div key={brain.id} className="flex items-start gap-3 p-3 rounded-md hover:bg-muted/50 transition-colors">
                      <Checkbox
                        id={checkboxId}
                        checked={selectedIds.has(brain.id)}
                        onCheckedChange={() => toggleBrain(brain.id)}
                        className="mt-1"
                      />
                      <label htmlFor={checkboxId} className="flex-1 cursor-pointer">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-foreground leading-none mb-1">{brain.title}</p>
                          {isExisting && (
                            <span className="flex items-center text-xs text-amber-500 font-medium">
                              <AlertTriangle className="w-3 h-3 mr-1" /> Already in library: imports as a copy
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-mono text-muted-foreground">{nodeCount} nodes • {brain.category}</p>
                      </label>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
            
            <div className="flex justify-end gap-3 pt-4">
              <Button variant="outline" onClick={clearPreview}>Cancel</Button>
              <Button onClick={handleImport} disabled={selectedIds.size === 0 || isImporting}>
                Digest & Sync to Library
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
