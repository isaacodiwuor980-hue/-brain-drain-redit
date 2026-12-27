import { useState } from "react";
import { useStories } from "@/hooks/use-stories";
import { useAuth } from "@/components/auth/AuthContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Plus } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDatabase } from "@/hooks/use-database";
import { useToast } from "@/hooks/use-toast";
import { useVisibleInterval } from "@/hooks/use-visible-interval";

export function ProfileNote() {
  const { addStory, stories } = useStories();
  const { user } = useAuth();
  const { brains } = useDatabase();
  const { toast } = useToast();
  const [isAddingNote, setIsAddingNote] = useState(false);
  const [noteContent, setNoteContent] = useState("");
  const [selectedBrainId, setSelectedBrainId] = useState<string>("none");
  // Publish guard — prevents duplicate notes on rapid double-click.
  const [isPublishing, setIsPublishing] = useState(false);

  // Refresh the expiry clock only while the tab is visible so hidden tabs do
  // not wake every 60s; useVisibleInterval also triggers an immediate refresh
  // upon returning to visibility so expired notes clear right away.
  const [now, setNow] = useState(() => Date.now());
  useVisibleInterval(() => setNow(Date.now()), 60_000);

  // Get active note for current user
  const activeNote = stories.find(s => s.userId === user?.id && s.type === "note" && s.expiresAt > now);

  const handlePublishNote = async () => {
    if (!noteContent || !user) return;
    if (isPublishing) return; // guard against rapid double-click
    setIsPublishing(true);
    try {
      await addStory({
        userId: user.id,
        authorName: user.displayName || user.username || "Anonymous",
        authorAvatar: user.avatarUrl,
        type: "note",
        content: noteContent,
        brainId: selectedBrainId !== "none" ? selectedBrainId : undefined
      });
      setIsAddingNote(false);
      setNoteContent("");
      setSelectedBrainId("none");
    } catch (error) {
      toast({ title: "Couldn't share note", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setIsPublishing(false);
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label={activeNote ? `Edit note: ${activeNote.content}` : "Share a note"}
        className="absolute -top-4 -right-4 bg-card border border-border shadow-md rounded-[16px] rounded-bl-sm px-3 py-1.5 cursor-pointer hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-transform z-20 flex items-center gap-1 group"
        onClick={() => setIsAddingNote(true)}
      >
        {activeNote ? (
          <span className="text-xs font-medium max-w-[100px] truncate">{activeNote.content}</span>
        ) : (
          <>
            <Plus className="w-3 h-3 text-muted-foreground group-hover:text-foreground" />
            <span className="text-xs font-medium text-muted-foreground group-hover:text-foreground">Note</span>
          </>
        )}
      </button>

      <Dialog open={isAddingNote} onOpenChange={setIsAddingNote}>
        <DialogContent className="max-w-sm rounded-[24px]">
          <DialogHeader>
            <DialogTitle>Share a Note</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>What's on your mind?</Label>
              <Input 
                value={noteContent} 
                onChange={e => setNoteContent(e.target.value)} 
                placeholder="Share a quick update..." 
                maxLength={60}
              />
            </div>
            <div className="space-y-2">
              <Label>Attach a Brain (Optional)</Label>
              <Select value={selectedBrainId} onValueChange={setSelectedBrainId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a Brain" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {brains.map(b => (
                    <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsAddingNote(false)}>Cancel</Button>
            <Button onClick={handlePublishNote} disabled={isPublishing || !noteContent}>
              {isPublishing ? "Sharing…" : "Share Note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
