import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { CircleHelp, FileText, ImagePlus, SmilePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useSocial } from "@/hooks/use-social";
import { sharedCirclePostsEnabled } from "@/lib/api/circle-posts";
import { useToast } from "@/hooks/use-toast";
import type { Post } from "@/lib/types";

const MAX_PHOTOS = 4;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

interface CircleComposerProps {
  circleId: string;
  circleName: string;
  authorId: string;
  authorName: string;
  /** The check-in form, shown when the member opens it. */
  checkIn: ReactNode;
}

/** Group-style "Write something…" box: text, photos, an article, or a check-in. */
export function CircleComposer({ circleId, circleName, authorId, authorName, checkIn }: CircleComposerProps) {
  const { addPost } = useSocial();
  const { toast } = useToast();
  const [content, setContent] = useState("");
  const [title, setTitle] = useState("");
  const [isArticle, setIsArticle] = useState(false);
  const [isQuestion, setIsQuestion] = useState(false);
  const [showCheckIn, setShowCheckIn] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);
  const [isPosting, setIsPosting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const addPhotos = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (photos.length + files.length > MAX_PHOTOS) {
      toast({ title: "Limit reached", description: `You can attach up to ${MAX_PHOTOS} photos.`, variant: "destructive" });
      return;
    }
    for (const file of files) {
      if (!file.type.startsWith("image/") || file.size > MAX_PHOTO_BYTES) {
        toast({ title: "Photo not added", description: `${file.name} must be an image under 5MB.`, variant: "destructive" });
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result === "string") setPhotos((current) => [...current, result].slice(0, MAX_PHOTOS));
      };
      reader.onerror = () => toast({ title: "Couldn't read photo", description: file.name, variant: "destructive" });
      reader.readAsDataURL(file);
    }
  };

  const publish = async () => {
    const text = content.trim();
    const heading = title.trim();
    if (isPosting || (!text && photos.length === 0)) return;
    if (isArticle && (!heading || !text)) {
      toast({ title: "An article needs a title and text", description: "Add both, then post.", variant: "destructive" });
      return;
    }
    setIsPosting(true);
    const post: Post = {
      id: crypto.randomUUID(),
      userId: authorId,
      authorName,
      topicId: "general",
      content: text,
      title: isArticle ? heading : undefined,
      postType: isQuestion ? "question" : "post",
      audience: "circle",
      communityId: circleId,
      communityName: circleName,
      mediaUrls: photos.length > 0 ? photos : undefined,
      reactions: { upvote: 0, downvote: 0 },
      commentCount: 0,
      createdAt: Date.now(),
    };
    try {
      const outcome = await addPost(post);
      setContent("");
      setTitle("");
      setPhotos([]);
      setIsArticle(false);
      setIsQuestion(false);
      toast(
        outcome.status === "published"
          ? { title: "Posted", description: `Your post is in ${circleName}.` }
          : { title: "Saved on this device", description: "Other members can't see this post." },
      );
    } catch (error) {
      // The text and photos stay in the box so nothing is lost.
      toast({ title: "Post not saved", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setIsPosting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-[16px] border bg-card p-4">
      {isArticle && (
        <Input aria-label="Article title" placeholder="Article title" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
      )}
      <Textarea
        aria-label={`Write something in ${circleName}`}
        placeholder={isArticle ? "Write your article…" : isQuestion ? "Ask the Circle…" : "Write something…"}
        rows={isArticle ? 10 : 3}
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
      {photos.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {photos.map((url, index) => (
            <div key={`${index}-${url.length}`} className="relative">
              <img src={url} alt={`Photo ${index + 1} to post`} className="max-h-48 w-full rounded-xl bg-muted object-contain" />
              <button
                type="button"
                aria-label={`Remove photo ${index + 1}`}
                className="absolute right-1 top-1 rounded-full bg-background/90 p-1"
                onClick={() => setPhotos((current) => current.filter((_, i) => i !== index))}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-4 gap-1 border-t pt-3">
        <input ref={fileInput} type="file" accept="image/*" multiple className="hidden" onChange={addPhotos} />
        <Button type="button" variant="ghost" size="sm" className="h-14 flex-col gap-1 px-1 text-xs" onClick={() => fileInput.current?.click()}>
          <ImagePlus className="h-5 w-5" /> Photo
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-pressed={isArticle} className={`h-14 flex-col gap-1 px-1 text-xs ${isArticle ? "bg-primary/15" : ""}`} onClick={() => { setIsArticle((v) => !v); setIsQuestion(false); }}>
          <FileText className="h-5 w-5" /> Article
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-pressed={isQuestion} className={`h-14 flex-col gap-1 px-1 text-xs ${isQuestion ? "bg-primary/15" : ""}`} onClick={() => { setIsQuestion((v) => !v); setIsArticle(false); }}>
          <CircleHelp className="h-5 w-5" /> Ask
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-pressed={showCheckIn} className={`h-14 flex-col gap-1 px-1 text-xs ${showCheckIn ? "bg-primary/15" : ""}`} onClick={() => setShowCheckIn((v) => !v)}>
          <SmilePlus className="h-5 w-5" /> Check in
        </Button>
        {(content.trim() || photos.length > 0) && (
          <Button
            type="button"
            size="sm"
            className="col-span-4 mt-2 h-10 rounded-full"
            disabled={isPosting || (!content.trim() && photos.length === 0)}
            aria-busy={isPosting}
            onClick={() => void publish()}
          >
            {isPosting ? "Posting…" : "Post"}
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {sharedCirclePostsEnabled()
          ? "Text posts are shared with this Circle. Photos, articles and check-ins stay on this device."
          : "Posts and check-ins stay on this device until shared Circle posts are switched on."}
      </p>
      {showCheckIn && <div className="space-y-3 border-t pt-3">{checkIn}</div>}
    </div>
  );
}
