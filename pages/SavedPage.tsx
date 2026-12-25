import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  FileText,
  FolderPlus,
  HelpCircle,
  MoreHorizontal,
  Plus,
  StickyNote,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProfile } from "@/hooks/use-profile";
import { useAuth } from "@/components/auth/AuthContext";
import { useSavedPosts } from "@/hooks/use-saved-posts";
import { useBoards } from "@/hooks/use-boards";
import { useToast } from "@/hooks/use-toast";
import { idb } from "@/lib/db";
import { isOwnedLocalPost } from "@/lib/local-record-policy";
import type { Post, Pin, SavedPost } from "@/lib/types";
import {
  availableSavedTypes,
  filterSavedByType,
  groupSavedByTime,
  savedExcerpt,
  savedTypeLabel,
  type SavedTypeFilter,
} from "@/lib/saved-posts";

const EMPTY_PINS: Pin[] = [];
const EMPTY_POSTS: Map<string, Post> = new Map();

function TypeIcon({ postType }: { postType: SavedPost["snapshot"]["postType"] }) {
  const className = "h-4 w-4 text-muted-foreground";
  if (postType === "question") return <HelpCircle className={className} aria-hidden="true" />;
  if (postType === "note") return <StickyNote className={className} aria-hidden="true" />;
  return <FileText className={className} aria-hidden="true" />;
}

/**
 * Saved screen.
 *
 * Layout follows the reference flow: two tabs (Saved items / Collections), an
 * "All types" filter, and rows grouped by Today / Past Week / Past Month. It is
 * intentionally honest about scope: saves live on this device because the
 * profile API has no bookmark field and shared-post surfaces are gate-closed.
 */
export function SavedPage() {
  const [, setLocation] = useLocation();
  const { profile } = useProfile();
  const { user } = useAuth();
  const activeOwnerId = user?.uid ?? user?.id ?? null;
  const ownerId = activeOwnerId && profile?.id === activeOwnerId ? activeOwnerId : null;
  const { toast } = useToast();
  const { items, isLoading, remove } = useSavedPosts(
    ownerId ?? undefined,
    ownerId ? profile?.bookmarkedPostIds : undefined,
  );
  const { boards, createBoard, addPin, loadPins } = useBoards(ownerId ?? undefined);

  const [tab, setTab] = useState<"items" | "collections">("items");
  const [typeFilter, setTypeFilter] = useState<SavedTypeFilter>("all");
  const [collectionTarget, setCollectionTarget] = useState<SavedPost | null>(null);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [creating, setCreating] = useState(false);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  // One cached read per opened board. Keyed by boardId so a stale response for
  // a previously opened collection can never render under the current one.
  const [boardData, setBoardData] = useState<{
    ownerId: string;
    boardId: string;
    pins: Pin[];
    posts: Map<string, Post>;
  } | null>(null);

  const types = useMemo(() => availableSavedTypes(items), [items]);
  const filtered = useMemo(() => filterSavedByType(items, typeFilter), [items, typeFilter]);
  const groups = useMemo(() => groupSavedByTime(filtered), [filtered]);

  const selectedBoard = boards.find((board) => board.id === selectedBoardId) ?? null;

  useEffect(() => {
    if (!selectedBoardId || !ownerId) return;
    const boardId = selectedBoardId;
    let cancelled = false;
    void (async () => {
      try {
        const [pins, posts] = await Promise.all([
          loadPins(boardId),
          idb.getAllStrict<Post>("posts"),
        ]);
        if (cancelled) return;
        const ownedPosts = posts.filter((post) => isOwnedLocalPost(post, ownerId));
        setBoardData({
          ownerId,
          boardId,
          pins,
          posts: new Map(ownedPosts.map((post) => [post.id, post])),
        });
      } catch {
        if (!cancelled) setBoardData({ ownerId, boardId, pins: [], posts: new Map() });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedBoardId, loadPins, ownerId]);

  const currentBoardData = boardData?.ownerId === ownerId && boardData.boardId === selectedBoardId
    ? boardData
    : null;
  const boardPins = currentBoardData?.pins ?? EMPTY_PINS;
  const boardPosts = currentBoardData?.posts ?? EMPTY_POSTS;
  const boardLoading = Boolean(selectedBoardId && ownerId) && !currentBoardData;

  const handleRemove = async (item: SavedPost) => {
    try {
      await remove(item.postId);
      toast({ title: "Removed from saved" });
    } catch {
      toast({ title: "Couldn't remove", description: "Please try again.", variant: "destructive" });
    }
  };

  const handleCopyLink = async (postId: string) => {
    const url = `${window.location.origin}/?postId=${encodeURIComponent(postId)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Link copied" });
    } catch {
      toast({ title: "Couldn't copy the link", variant: "destructive" });
    }
  };

  const handleCreateCollection = async () => {
    const name = newCollectionName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const boardId = await createBoard(name);
      setNewCollectionName("");
      if (collectionTarget) {
        await addPin(boardId, collectionTarget.postId);
        toast({ title: "Added to collection", description: name });
        setCollectionTarget(null);
        setSelectedBoardId(boardId);
      } else {
        toast({ title: "Collection created", description: name });
        setSelectedBoardId(boardId);
      }
    } catch (error) {
      toast({
        title: "Couldn't create the collection",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setCreating(false);
    }
  };

  const handlePinToBoard = async (boardId: string, boardName: string) => {
    if (!collectionTarget) return;
    try {
      await addPin(boardId, collectionTarget.postId);
      toast({ title: "Added to collection", description: boardName });
      setCollectionTarget(null);
    } catch {
      toast({ title: "Couldn't add to collection", variant: "destructive" });
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-24 pt-4 sm:px-6">
      <header className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 rounded-full"
          onClick={() => setLocation("/")}
          aria-label="Back to home"
        >
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <h1 className="flex-1 text-xl font-bold tracking-tight">Saved</h1>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 rounded-full"
          onClick={() => {
            setTab("collections");
            setSelectedBoardId(null);
          }}
          aria-label="New collection"
        >
          <Plus className="h-5 w-5" aria-hidden="true" />
        </Button>
      </header>

      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as "items" | "collections")}
        className="mt-2"
      >
        <TabsList className="h-auto w-full justify-start gap-2 bg-transparent p-0">
          <TabsTrigger
            value="items"
            className="rounded-full border border-border px-4 py-1.5 text-sm data-[state=active]:border-primary/50 data-[state=active]:bg-primary/10 data-[state=active]:text-primary"
          >
            Saved items
          </TabsTrigger>
          <TabsTrigger
            value="collections"
            className="rounded-full border border-border px-4 py-1.5 text-sm data-[state=active]:border-primary/50 data-[state=active]:bg-primary/10 data-[state=active]:text-primary"
          >
            Collections
          </TabsTrigger>
        </TabsList>

        <TabsContent value="items" className="mt-4">
          <div className="mb-4 flex items-center gap-2">
            <Select
              value={typeFilter}
              onValueChange={(value) => setTypeFilter(value as SavedTypeFilter)}
            >
              <SelectTrigger
                className="h-9 w-auto gap-2 rounded-full border-border px-3 text-sm"
                aria-label="Filter by type"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {types.map((type) => (
                  <SelectItem key={type} value={type}>
                    {type === "all" ? "All types" : savedTypeLabel(type)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {isLoading ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading saved posts">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-3">
                  <div className="h-12 w-12 animate-pulse rounded-lg bg-muted" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
                    <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
                  </div>
                </div>
              ))}
            </div>
          ) : groups.length === 0 ? (
            <EmptyState
              icon={<Bookmark className="h-8 w-8 text-muted-foreground" aria-hidden="true" />}
              title={items.length === 0 ? "Nothing saved yet" : "No saved posts of this type"}
              description={
                items.length === 0
                  ? "Tap the bookmark on any post and it will show up here, on this device."
                  : "Try a different filter."
              }
              action={
                items.length === 0 ? (
                  <Button className="rounded-xl" onClick={() => setLocation("/")}>
                    Browse the feed
                  </Button>
                ) : null
              }
            />
          ) : (
            <div className="space-y-6">
              {groups.map((group) => (
                <section key={group.bucket} aria-labelledby={`saved-${group.bucket}`}>
                  <h2
                    id={`saved-${group.bucket}`}
                    className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {group.label}
                  </h2>
                  <ul className="divide-y divide-border/60">
                    {group.items.map((item) => (
                      <li key={item.id} className="flex items-center gap-3 py-3">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted">
                          <TypeIcon postType={item.snapshot.postType} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {item.snapshot.title?.trim() ||
                              savedExcerpt(item.snapshot.content) ||
                              "Saved post"}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {savedTypeLabel(item.snapshot.postType)}
                            {item.snapshot.authorName ? ` · ${item.snapshot.authorName}` : ""}
                            {!item.snapshot.content ? " · Not available on this device" : ""}
                          </p>
                        </div>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 rounded-full text-muted-foreground"
                              aria-label={`More options for ${item.snapshot.title ?? "saved post"}`}
                            >
                              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52 rounded-xl">
                            <DropdownMenuItem onClick={() => setCollectionTarget(item)}>
                              <FolderPlus className="mr-2 h-4 w-4" aria-hidden="true" /> Add to
                              collection
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => void handleCopyLink(item.postId)}>
                              <Copy className="mr-2 h-4 w-4" aria-hidden="true" /> Copy link
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onClick={() => void handleRemove(item)}
                            >
                              <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" /> Remove from
                              saved
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="collections" className="mt-4">
          {selectedBoard ? (
            <div>
              <div className="mb-3 flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1 rounded-full"
                  onClick={() => setSelectedBoardId(null)}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Collections
                </Button>
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
                  {selectedBoard.name}
                </h2>
              </div>
              {boardLoading ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
              ) : boardPins.length === 0 ? (
                <EmptyState
                  icon={<FolderPlus className="h-8 w-8 text-muted-foreground" aria-hidden="true" />}
                  title="This collection is empty"
                  description="Add saved posts to it from the Saved items tab."
                />
              ) : (
                <ul className="divide-y divide-border/60">
                  {boardPins.map((pin) => {
                    const post = boardPosts.get(pin.postId);
                    const savedSnapshot = items.find((item) => item.postId === pin.postId)?.snapshot;
                    const postType = post?.postType ?? post?.type ?? savedSnapshot?.postType;
                    const title = post?.title || savedSnapshot?.title;
                    const content = post?.content ?? savedSnapshot?.content ?? "";
                    const authorName = post?.authorName ?? savedSnapshot?.authorName;
                    return (
                      <li key={pin.id} className="flex items-center gap-3 py-3">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted">
                          <TypeIcon postType={postType} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {title || savedExcerpt(content) || "Saved post"}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {savedTypeLabel(postType)}
                            {authorName ? ` · ${authorName}` : ""}
                            {!post && !savedSnapshot?.content ? " · Not available on this device" : ""}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-border p-3">
                <Label htmlFor="new-collection" className="text-xs font-medium">
                  New collection
                </Label>
                <div className="mt-1.5 flex gap-2">
                  <Input
                    id="new-collection"
                    value={newCollectionName}
                    onChange={(event) => setNewCollectionName(event.target.value)}
                    placeholder="e.g. Research to revisit"
                    className="h-9 rounded-lg"
                    maxLength={80}
                  />
                  <Button
                    className="h-9 rounded-lg"
                    disabled={creating || !newCollectionName.trim()}
                    onClick={() => void handleCreateCollection()}
                  >
                    Create
                  </Button>
                </div>
              </div>

              {boards.length === 0 ? (
                <EmptyState
                  icon={<FolderPlus className="h-8 w-8 text-muted-foreground" aria-hidden="true" />}
                  title="No collections yet"
                  description="Collections group saved posts by topic, like folders. They stay on this device."
                />
              ) : (
                <ul className="divide-y divide-border/60">
                  {boards.map((board) => (
                    <li key={board.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedBoardId(board.id)}
                        className="flex w-full items-center gap-3 py-3 text-left hover:bg-muted/40"
                      >
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted">
                          <Bookmark className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                        </div>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {board.name}
                        </span>
                        <ChevronDown
                          className="h-4 w-4 -rotate-90 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>

      <Dialog
        open={collectionTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCollectionTarget(null);
            setNewCollectionName("");
          }
        }}
      >
        <DialogContent className="rounded-2xl sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Add to collection</DialogTitle>
            <DialogDescription>Choose a collection, or create one.</DialogDescription>
          </DialogHeader>
          {boards.length > 0 ? (
            <ul className="max-h-56 space-y-1 overflow-y-auto">
              {boards.map((board) => (
                <li key={board.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted"
                    onClick={() => void handlePinToBoard(board.id, board.name)}
                  >
                    <Bookmark className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{board.name}</span>
                    <Check
                      className="h-4 w-4 text-primary opacity-0 transition-opacity hover:opacity-100"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No collections yet. Name one below.</p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="collection-name" className="text-xs font-medium">
              New collection name
            </Label>
            <Input
              id="collection-name"
              value={newCollectionName}
              onChange={(event) => setNewCollectionName(event.target.value)}
              placeholder="e.g. Read later"
              className="h-9 rounded-lg"
              maxLength={80}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="ghost"
              className="rounded-lg"
              onClick={() => setCollectionTarget(null)}
            >
              Cancel
            </Button>
            <Button
              className="rounded-lg"
              disabled={creating || !newCollectionName.trim()}
              onClick={() => void handleCreateCollection()}
            >
              Create &amp; add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-10 text-center">
      {icon}
      <div>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}
