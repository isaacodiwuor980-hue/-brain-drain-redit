/** Mutual followers and visible labels for another account, loaded on request. */
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/auth/AuthContext";
import { api } from "@/lib/api-client";
import { env } from "@/lib/env";
import { isGuestUser } from "@/lib/user-data";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";

interface Mutuals { mutual: boolean; followsYou: boolean; count: number; people: { displayName: string }[] }
interface Labels { expertise: { domain: string; label: string }[]; socialStyle: string | null }

export function mutualsSentence({ mutual, followsYou, count, people }: Mutuals): string[] {
  const lines: string[] = [];
  if (mutual) lines.push("You follow each other.");
  else if (followsYou) lines.push("Follows you.");
  if (count > 0 && people.length > 0) {
    const names = people.map((p) => p.displayName).join(", ");
    const more = count - people.length;
    lines.push(`Followed by ${names}${more > 0 ? ` and ${more} more you follow` : ""}.`);
  }
  return lines;
}

export function PersonContext({ userId }: { userId: string }) {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const [state, setState] = useState<{ userId: string; lines: string[]; labels: string[] } | "loading" | null>(null);
  if (!env.apiEnabled || !env.features.followingFeed || !ownerId || isGuestUser(user)) return null;

  const load = async () => {
    setState("loading");
    let lines: string[] = [];
    let labels: string[] = [];
    try {
      const options = { headers: { Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` }, retries: 0 };
      const id = encodeURIComponent(userId);
      // Either part may be switched off on the server; show whatever answers.
      const [mutuals, profile] = await Promise.allSettled([
        api.get<Mutuals>(`/api/discover/mutuals/${id}`, options),
        api.get<Labels>(`/api/profiles/${id}/labels`, options),
      ]);
      if (mutuals.status === "fulfilled" && Array.isArray(mutuals.value?.people)) lines = mutualsSentence(mutuals.value);
      if (profile.status === "fulfilled" && Array.isArray(profile.value?.expertise)) {
        labels = profile.value.expertise.map((item) => item.label);
        if (profile.value.socialStyle) labels.push(profile.value.socialStyle);
      }
    } catch {
      // Sign-in could not be verified: show nothing rather than guess.
    }
    setState({ userId, lines, labels });
  };

  const shown = state !== "loading" && state?.userId === userId ? state : null;
  if (!shown) {
    return (
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" disabled={state === "loading"} onClick={() => void load()}>
        {state === "loading" ? "Loading…" : "About this person"}
      </Button>
    );
  }
  return (
    <div className="mt-1 space-y-1 text-xs text-muted-foreground">
      {shown.lines.map((line) => <p key={line}>{line}</p>)}
      {shown.labels.map((label) => <Badge key={label} variant="secondary" className="mr-1">{label}</Badge>)}
      {shown.lines.length === 0 && shown.labels.length === 0 && <p>Nothing to show yet.</p>}
    </div>
  );
}
