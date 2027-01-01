import { useState } from "react";
import { useLocation } from "wouter";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Plus, Globe, Lock, ShieldAlert, Image as ImageIcon, X } from "lucide-react";
import { useCommunities } from "@/hooks/use-communities";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/auth/AuthContext";
import { env } from "@/lib/env";
import { displayNameOr, userIdOr } from "@/lib/user-data";
import { creatorMembership } from "@/lib/circle-membership";
import {
  CURATED_CIRCLE_TAGS,
  MAX_CIRCLE_TAGS,
  normaliseCircleTags,
  toggleCircleTag,
} from "@/lib/circle-admin";

const MAX_IMAGE_BYTES = 1024 * 1024; // 1MB cap for circle images

export function CreateCircleDialog() {
  const { addCommunity, isShared } = useCommunities();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const currentDisplayName = displayNameOr(user);

  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // Mission and scope are optional. These populate the `charter` field on the Community record.
  const [mission, setMission] = useState("");
  const [scope, setScope] = useState("");
  const [category, setCategory] = useState("");
  // Curated tags, max two — the same taxonomy and cap the Circle admin sheet
  // enforces, so a newly created Circle is editable straight away.
  const [tags, setTags] = useState<string[]>([]);
  const [tagError, setTagError] = useState<string | null>(null);
  const [language, setLanguage] = useState("English");
  const [location, setLocation] = useState("");
  const [privacy, setPrivacy] = useState<"public" | "restricted" | "private">("public");
  const allowMature = false;
  // Cover + icon images — stored as data URLs (capped at 1MB each).
  // Bug fix: previously the dashed upload boxes were dead UI. Now they
  // trigger a real file input and the resulting data URL is persisted
  // on the Community record (image = icon, coverImage = cover).
  const [iconDataUrl, setIconDataUrl] = useState<string | null>(null);
  const [coverDataUrl, setCoverDataUrl] = useState<string | null>(null);
  // Create guard — prevents duplicate circles on rapid double-click.
  const [isCreating, setIsCreating] = useState(false);

  const readImageAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });

  const handlePickImage = async (which: "icon" | "cover") => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      if (file.size > MAX_IMAGE_BYTES) {
        toast({
          title: "Image too large",
          description: "Please choose an image under 1MB.",
          variant: "destructive",
        });
        return;
      }
      try {
        const dataUrl = await readImageAsDataUrl(file);
        if (which === "icon") setIconDataUrl(dataUrl);
        else setCoverDataUrl(dataUrl);
      } catch {
        toast({ title: "Couldn't read image", variant: "destructive" });
      }
    };
    input.click();
  };

  const handleCreate = async () => {
    if (!name.trim()) return;
    if (isCreating) return; // guard against rapid double-click
    setIsCreating(true);
    try {
      // Persist ALL collected fields — previously privacy, category,
      // tags, language, location, allowMature were silently dropped.
      const tagsArray = normaliseCircleTags(tags);
      const currentUserId = userIdOr(user);
      const circleId = crypto.randomUUID();
      await addCommunity({
        id: circleId,
        name: name.trim(),
        description: description.trim(),
        // Room migration (Phase 4): store the charter.
        charter: { mission: mission.trim() || description.trim() || name.trim(), scope: scope.trim() || description.trim() || "" },
        // Room migration (Phase 4): the creator is a member + steward from
        // the start so the Room is usable and has an owner to manage roles.
        joinStatus: "member",
        isJoined: true,
        role: "steward",
        createdBy: currentUserId,
        ...creatorMembership(currentDisplayName),
        active: true,
        image: iconDataUrl || undefined,
        coverImage: coverDataUrl || undefined,
        category: category.trim() || undefined,
        tags: tagsArray.length > 0 ? tagsArray : undefined,
        language: language.trim() || undefined,
        location: location.trim() || undefined,
        privacy,
        allowMature,
      });

      setOpen(false);
      // Reset all fields — previously several fields leaked into the
      // next creation session.
      setName("");
      setDescription("");
      setMission("");
      setScope("");
      setCategory("");
      setTags([]);
      setTagError(null);
      setLanguage("English");
      setLocation("");
      setPrivacy("public");
      setIconDataUrl(null);
      setCoverDataUrl(null);
      toast({
        title: "Circle created",
        description: isShared
          ? "Your Circle is now available to members."
          : "Your Circle is saved on this device only.",
      });
      // Land inside the new Circle, where the post box is.
      navigate(`/circles/${encodeURIComponent(circleId)}`);
    } catch (error) {
      toast({
        title: "Couldn't create Circle",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="w-4 h-4 mr-2" />
          New Circle
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-2xl">Create Circle</DialogTitle>
        </DialogHeader>

        <div className="space-y-6 pt-4">
          <div className="space-y-4">
                        <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label>Circle Name</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Daily Hackers"
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label>Description</Label>
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What is the focus of this Circle?"
                />
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <h3 id="create-circle-privacy-label" className="text-lg font-semibold">Who can join</h3>
            <div
              role="radiogroup"
              aria-labelledby="create-circle-privacy-label"
              className="grid gap-4 sm:grid-cols-3"
            >
              <button
                type="button"
                role="radio"
                aria-checked={privacy === "public"}
                onClick={() => setPrivacy("public")}
                className={`rounded-xl border bg-card p-4 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${privacy === "public" ? "border-primary ring-1 ring-primary" : "hover:border-primary/50"}`}
              >
                <Globe className="w-6 h-6 mb-2 text-blue-500" aria-hidden="true" />
                <div className="text-base font-semibold leading-none tracking-tight">Public · Open</div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Anyone can discover and join.
                </p>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={privacy === "restricted"}
                onClick={() => setPrivacy("restricted")}
                className={`rounded-xl border bg-card p-4 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${privacy === "restricted" ? "border-primary ring-1 ring-primary" : "hover:border-primary/50"}`}
              >
                <ShieldAlert className="w-6 h-6 mb-2 text-yellow-500" aria-hidden="true" />
                <div className="text-base font-semibold leading-none tracking-tight">Restricted · Gated</div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Visible publicly. Joining requires approval.
                </p>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={privacy === "private"}
                disabled={isShared && !env.features.sharedCircleInvitations}
                onClick={() => {
                  if (!isShared || env.features.sharedCircleInvitations) setPrivacy("private");
                }}
                className={`rounded-xl border bg-card p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isShared && !env.features.sharedCircleInvitations ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} ${privacy === "private" ? "border-primary ring-1 ring-primary" : "hover:border-primary/50"}`}
              >
                <Lock className="w-6 h-6 mb-2 text-red-500" aria-hidden="true" />
                <div className="text-base font-semibold leading-none tracking-tight">
                  {isShared ? "Private · Invite-only" : "Private · Device-only"}
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {isShared
                    ? env.features.sharedCircleInvitations
                      ? "Only invited accounts can discover or join this Circle."
                      : "Unavailable until the secure invitation release gate is enabled."
                    : "Saved on this device only. Not encrypted or shared; do not use for sensitive content."}
                </p>
              </button>
            </div>
          </div>

          <details className="group rounded-[16px] border">
            <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium">
              More options: photo, mission, tags and language
            </summary>
            <div className="space-y-4 border-t p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {/* Mission and scope populate the Circle's charter. */}
              <div className="space-y-2 sm:col-span-2">
                <Label>
                  Mission (optional)
                </Label>
                <Textarea
                  value={mission}
                  onChange={(e) => setMission(e.target.value)}
                  placeholder="One sentence: what does this Circle exist to do? (e.g. Find a functional cure for HIV)"
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label>Scope (optional)</Label>
                <Textarea
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  placeholder="What's in-bounds vs out-of-bounds for this Circle?"
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label>Cover Image &amp; Icon</Label>
                <div className="flex gap-4">
                  {/* Icon picker — square, becomes the circle's avatar. */}
                  <button
                    type="button"
                    onClick={() => handlePickImage("icon")}
                    disabled={isShared}
                    className="relative w-20 h-20 rounded-[16px] bg-muted border-2 border-dashed flex items-center justify-center cursor-pointer hover:bg-muted/80 overflow-hidden transition-colors group disabled:cursor-not-allowed disabled:opacity-60"
                    aria-label="Pick an icon image"
                  >
                    {iconDataUrl ? (
                      <>
                        <img
                          src={iconDataUrl}
                          alt="Icon preview"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                          <span className="text-[10px] text-white font-medium">Change</span>
                        </div>
                      </>
                    ) : (
                      <ImageIcon className="w-8 h-8 text-muted-foreground" />
                    )}
                  </button>
                  {/* Cover picker — wide, becomes the circle's banner. */}
                  <button
                    type="button"
                    onClick={() => handlePickImage("cover")}
                    disabled={isShared}
                    className="relative flex-1 h-20 rounded-[16px] bg-muted border-2 border-dashed flex items-center justify-center cursor-pointer hover:bg-muted/80 overflow-hidden transition-colors group disabled:cursor-not-allowed disabled:opacity-60"
                    aria-label="Pick a cover image"
                  >
                    {coverDataUrl ? (
                      <>
                        <img
                          src={coverDataUrl}
                          alt="Cover preview"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                          <span className="text-[10px] text-white font-medium">Change</span>
                        </div>
                      </>
                    ) : (
                      <span className="text-sm text-muted-foreground">Upload Cover Image</span>
                    )}
                  </button>
                  {/* Clear button — visible only when at least one image is set. */}
                  {(iconDataUrl || coverDataUrl) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="self-start"
                      onClick={() => {
                        setIconDataUrl(null);
                        setCoverDataUrl(null);
                      }}
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  PNG/JPG, max 1MB each. Images are device-local until shared Circle Storage is
                  implemented.
                </p>
              </div>
              <div className="space-y-2">
                <Label>Category</Label>
                <Input
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="e.g. Technology"
                />
              </div>
              <div className="space-y-2">
                <Label>
                  Tags ({tags.length} of {MAX_CIRCLE_TAGS} selected)
                </Label>
                <div className="flex flex-wrap gap-2">
                  {CURATED_CIRCLE_TAGS.map((tag) => {
                    const selected = tags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          const result = toggleCircleTag(tags, tag);
                          setTags(result.tags);
                          setTagError(result.error ?? null);
                        }}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          selected
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
                {tagError && (
                  <p role="alert" className="text-xs text-destructive">
                    {tagError}
                  </p>
                )}
                <p className="text-[11px] text-muted-foreground">
                  Curated tags keep Circles comparable. You can change them later in Circle
                  settings.
                </p>
              </div>
              <div className="space-y-2">
                <Label>Language</Label>
                <Input
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  placeholder="English"
                />
              </div>
              <div className="space-y-2">
                <Label>Location (optional)</Label>
                <Input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Global or City"
                />
              </div>
            </div>
          <div className="space-y-4">
            <h3 className="text-lg font-semibold">Content Settings</h3>
            <div className="flex items-center justify-between p-4 border rounded-[16px] bg-card">
              <div className="space-y-0.5">
                <Label className="text-base">Allow Mature Content</Label>
                <p className="text-sm text-muted-foreground">
                  Unavailable until age verification and safe-search enforcement are implemented.
                </p>
              </div>
              <Switch checked={false} disabled aria-label="Mature content unavailable" />
            </div>
          </div>

            </div>
          </details>

          <Button
            className="w-full mt-4"
            size="lg"
            onClick={handleCreate}
            disabled={isCreating || !name.trim()}
          >
            {isCreating ? "Creating…" : "Create Circle"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
