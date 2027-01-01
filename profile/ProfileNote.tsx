import { useState } from "react";
import { useStories } from "@/hooks/use-stories";
import { useAuth } from "@/components/auth/AuthContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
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
    if (!noteContent.trim() || !user) return;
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
        className="absolute -top-9 -right-6 whitespace-nowrap bg-card border border-border shadow-md rounded-[16px] rounded-bl-sm px-3 py-1.5 cursor-pointer hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-transform z-20 flex items-center gap-1 group"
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
        <DialogContent className="max-w-sm gap-0 rounded-[24px] p-0 overflow-hidden">
          <DialogHeader className="border-b border-border/50 px-5 py-4">
            <DialogTitle className="text-center text-base">New note</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center gap-2 px-5 pt-6">
            <div className="relative w-full max-w-[16rem] rounded-3xl border border-border/60 bg-muted/40 px-4 py-3 shadow-sm">
              <textarea
                aria-label="Note text"
                value={noteContent}
                onChange={e => setNoteContent(e.target.value)}
                placeholder="What's on your mind?"
                maxLength={60}
                rows={2}
                autoFocus
                className="w-full resize-none bg-transparent text-center text-base leading-snug outline-none placeholder:text-muted-foreground"
              />
              <span aria-hidden className="absolute -bottom-2 left-1/2 h-4 w-4 -translate-x-1/2 rotate-45 border-b border-r border-border/60 bg-muted" />
            </div>
            <Avatar className="mt-2 h-16 w-16 border">
              <AvatarImage src={user?.avatarUrl} alt="" />
              <AvatarFallback className="bg-muted font-semibold">
                {(user?.displayName || user?.username || "Me").slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <p className="text-xs text-muted-foreground" aria-live="polite">
              Disappears after 24 hours · {noteContent.length}/60
            </p>
          </div>
          <div className="space-y-3 px-5 pb-5 pt-4">
            <Select value={selectedBrainId} onValueChange={setSelectedBrainId}>
              <SelectTrigger aria-label="Attach a Brain (optional)" className="rounded-full">
                <SelectValue placeholder="Attach a Brain (optional)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No Brain attached</SelectItem>
                {brains.map(b => (
                  <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button className="w-full rounded-full font-semibold" onClick={handlePublishNote} disabled={isPublishing || !noteContent.trim()}>
              {isPublishing ? "Sharing…" : "Share note"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
