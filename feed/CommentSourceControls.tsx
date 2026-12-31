/** House / Mouth: a reader's view of what kind of source a comment is. */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/auth/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import type { CommentSourceLabel } from "@/lib/comment-source-label";
import { isGuestUser } from "@/lib/user-data";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";

const NAMES = { house: "House", mouth: "Mouth" } as const;

export function CommentSourceControls({ commentId, label, mine, canChoose, onSaved }: {
  commentId: string;
  label: CommentSourceLabel;
  mine: "house" | "mouth" | null;
  canChoose: boolean;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const ownerId = user?.uid ?? user?.id ?? null;

  const choose = async (source: "house" | "mouth") => {
    if (!ownerId) return;
    setSaving(true);
    try {
      await api.request(`/api/comments/${encodeURIComponent(commentId)}/source`, {
        method: "PUT",
        json: { source: mine === source ? null : source },
        headers: { Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` },
      });
      onSaved();
    } catch {
      toast({ title: "Not saved", description: "Your source choice was not recorded.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      {label !== "unclassified" && <span className="font-semibold">Readers say: {NAMES[label]}</span>}
      {canChoose && ownerId && !isGuestUser(user) && (["house", "mouth"] as const).map((source) => (
        <Button
          key={source}
          type="button"
          variant={mine === source ? "secondary" : "ghost"}
          size="sm"
          className="h-6 rounded-full px-2 text-[12px]"
          disabled={saving}
          aria-pressed={mine === source}
          title={source === "house" ? "Based on evidence you can check" : "Word of mouth or personal experience"}
          onClick={() => void choose(source)}
        >
          {NAMES[source]}
        </Button>
      ))}
    </div>
  );
}
