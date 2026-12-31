import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { setRepost } from "@/lib/api/weighted-votes";
import { env } from "@/lib/env";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { isGuestUser } from "@/lib/user-data";
import { useAuth } from "@/components/auth/AuthContext";
import type { Post } from "@/lib/types";

/** Repost and undo for a shared, public post. */
export function useRepost(post: Post, offline: boolean) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [reposted, setReposted] = useState(false);
  const [delta, setDelta] = useState(0);
  const [busy, setBusy] = useState(false);
  const ownerId = user && !isGuestUser(user) ? user.uid ?? user.id ?? null : null;

  const blocked = !env.apiEnabled || !env.features.sharedPosts ? "Reposting isn't available on this device."
    : post.localOnly || (post.audience && post.audience !== "public") ? "Only public posts can be reposted."
    : !ownerId ? "Sign in to repost."
    : offline ? "Connect to the internet to repost."
    : null;

  const toggle = async () => {
    if (blocked || !ownerId) {
      toast({ title: "Not reposted", description: blocked ?? "Sign in to repost." });
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const result = await setRepost(post.id, !reposted, await getVerifiedAuthToken(ownerId));
      setReposted(result.reposted);
      if (result.changed) setDelta((value) => value + (result.reposted ? 1 : -1));
      toast({
        title: !result.reposted ? "Repost removed" : result.changed ? "Reposted" : "You already reposted this",
        description: result.reposted ? "Tap repost again to undo." : undefined,
      });
    } catch {
      toast({ title: "Repost not saved", description: "Please try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const count = Math.max(0, (post.repostCount || post.reactions?.repost || 0) + delta);
  return { reposted, count, busy, available: !blocked, toggle };
}
