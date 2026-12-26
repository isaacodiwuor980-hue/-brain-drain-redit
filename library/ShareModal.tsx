import { useState } from "react";
import type { Brain, Branch, Node } from "@/lib/types";
import { idb } from "@/lib/db";
import { useAuth } from "@/components/auth/AuthContext";
import { preparePortableBrainShare } from "@/lib/prepare-brain-share";
import { SHARE_URL_WARN_LENGTH } from "@/lib/share-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Link2, Copy, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  brain: Brain | null;
}

/**
 * Exports one owner-verified Brain into a portable URL hash.
 * No cloud publication, public directory entry or live synchronization occurs.
 */
export function ShareModal({ isOpen, onClose, brain }: ShareModalProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [shareUrl, setShareUrl] = useState("");
  const [isPreparing, setIsPreparing] = useState(false);
  const [isCopied, setIsCopied] = useState(false);

  const resetAndClose = () => {
    setShareUrl("");
    setIsCopied(false);
    onClose();
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setIsCopied(true);
      toast({ title: "Portable link copied", description: "Anyone with this link can import a separate Brain copy. Edits do not sync back." });
    } catch {
      setIsCopied(false);
      toast({ title: "Link is ready to copy", description: "Clipboard access was blocked. Select the link shown below and copy it manually." });
    }
  };

  const handleCreateLink = async () => {
    if (!brain || isPreparing) return;
    setIsPreparing(true);
    setShareUrl("");
    setIsCopied(false);
    try {
      const ownerId = user?.uid ?? user?.id ?? null;
      if (!ownerId) {
        throw new Error("Only the verified owner of this local Brain can create a portable share link.");
      }
      const allBranches = await idb.getAllStrict<Branch>("branches");
      const brainBranches = allBranches.filter((item) => item.brain_id === brain.id);
      const branch =
        (brain.active_branch ? brainBranches.find((item) => item.name === brain.active_branch) : undefined) ??
        brainBranches.find((item) => item.isMain) ??
        brainBranches.find((item) => item.name === "main") ??
        await idb.ensureLocalBrainDefaultBranch<Brain, Branch>(brain.id, ownerId, {
          id: crypto.randomUUID(),
          brain_id: brain.id,
          name: "main",
          isMain: true,
          root_node_id: brain.root_node_id ?? null,
          created_at: Date.now(),
        });
      const snapshot = await idb.readLocalBrainBranchSnapshot<Brain, Branch, Node>(brain.id, branch.id, ownerId);
      const url = preparePortableBrainShare(
        { ...snapshot.brain, root_node_id: snapshot.rootNodeId },
        snapshot.nodes,
        ownerId,
        window.location.origin,
        window.location.pathname,
      );
      setShareUrl(url);
      await copyUrl(url);
      if (url.length > SHARE_URL_WARN_LENGTH) {
        toast({
          title: "Large portable link",
          description: "Some messaging apps may truncate long links. This URL contains the exported Brain data; it is not a cloud-hosted share.",
          variant: "destructive",
        });
      }
    } catch (error) {
      toast({
        title: "Could not create portable link",
        description: error instanceof Error ? error.message : "The Brain was not exported.",
        variant: "destructive",
      });
    } finally {
      setIsPreparing(false);
    }
  };

  if (!brain) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) resetAndClose(); }}>
      <DialogContent className="sm:max-w-md bg-card border-border/50">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="w-5 h-5 text-primary" />
            Portable Brain link
          </DialogTitle>
          <DialogDescription>
            Create a link containing an export of “{brain.title}”. It is not uploaded to the public library or stored on a sharing server. Anyone with the link can import an independent copy; later edits will not sync back to your Brain.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-3">
          <p className="text-sm text-muted-foreground">
            Account identifiers, cloud revision cursors and private file attachments are not included. Link creation is blocked when the Brain contains private attachments or records that do not belong to the active account.
          </p>
          <Button className="w-full" onClick={() => void handleCreateLink()} disabled={isPreparing}>
            {isPreparing ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Preparing link…</> : <><Link2 className="w-4 h-4 mr-2" />Create portable link</>}
          </Button>
          {shareUrl && (
            <div className="space-y-2">
              <label htmlFor="portable-brain-link" className="text-xs font-medium text-muted-foreground">Portable link</label>
              <textarea
                id="portable-brain-link"
                readOnly
                value={shareUrl}
                rows={4}
                className="w-full rounded-md border bg-muted/40 p-2 text-xs font-mono break-all"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button variant="outline" className="w-full" onClick={() => void copyUrl(shareUrl)}>
                <Copy className="w-4 h-4 mr-2" />{isCopied ? "Copy link again" : "Copy link"}
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
