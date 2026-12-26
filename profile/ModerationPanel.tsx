/** Admin only: reported and flagged posts, the vote check, and expert evidence. */
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { env } from "@/lib/env";
import { isGuestUser } from "@/lib/user-data";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";

interface Item { postId: string; excerpt: string; reports: number; flags: string[] }
interface Burst { postId: string }

export function ModerationPanel() {
  const { user } = useAuth();
  const { toast } = useToast();
  const ownerId = user?.uid ?? user?.id ?? null;
  const enabled = Boolean(env.apiEnabled && env.features.sharedPosts && ownerId && !isGuestUser(user));
  const [queue, setQueue] = useState<{ ownerId: string; items: Item[] } | null>(null);
  const [downvoted, setDownvoted] = useState<Burst[]>([]);
  const [form, setForm] = useState({ userId: "", domain: "", sourceId: "", score: "1" });
  const headers = useCallback(async () => ({ Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` }), [ownerId]);

  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled || !ownerId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const data = await api.get<{ items: Item[] }>("/api/moderation/queue", {
          headers: await headers(), signal: controller.signal, retries: 0,
        });
        if (!controller.signal.aborted && Array.isArray(data.items)) setQueue({ ownerId, items: data.items });
      } catch {
        // Not an admin, or unavailable: the panel stays hidden.
      }
    })();
    return () => controller.abort();
  }, [enabled, ownerId, headers, version]);

  if (!enabled || queue?.ownerId !== ownerId) return null;

  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      toast({ title: done });
      setVersion((n) => n + 1);
    } catch (error) {
      toast({ title: "Not done", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
    }
  };
  const resolve = (postId: string) => run(async () => api.request(`/api/moderation/reports/${encodeURIComponent(postId)}/resolve`, {
    method: "POST", headers: await headers(),
  }), "Reports closed");
  const hide = (postId: string) => run(async () => api.request(`/api/moderation/posts/${encodeURIComponent(postId)}/decision`, {
    method: "POST", headers: await headers(), json: { decision: "hidden", reasonCode: "other", requestId: crypto.randomUUID() },
  }), "Post hidden");
  const scan = () => run(async () => {
    const result = await api.request<{ downvoteReview?: Burst[] }>("/api/moderation/coordination/scan", { method: "POST", headers: await headers() });
    setDownvoted(result.downvoteReview ?? []);
  }, "Vote check finished");
  const record = () => run(async () => api.request("/api/expertise/evidence", {
    method: "POST",
    headers: await headers(),
    json: {
      userId: form.userId.trim(), domain: form.domain.trim(), sourceId: form.sourceId.trim(), sourceVersion: "1",
      idempotencyKey: crypto.randomUUID(), type: "task_solution_verified", rubricVersion: "manual-1",
      outcomeValue: Number(form.score),
    },
  }), "Evidence recorded");

  const field = (key: keyof typeof form, label: string) => (
    <label className="block text-xs text-muted-foreground">
      {label}
      <Input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <h3 className="text-sm font-medium">Moderation</h3>
        {queue.items.length === 0 && <p className="text-sm text-muted-foreground">Nothing is waiting.</p>}
        {queue.items.map((item) => (
          <div key={item.postId} className="rounded-md border p-3 space-y-2">
            <p className="text-sm">{item.excerpt || item.postId}</p>
            <p className="text-xs text-muted-foreground">
              {item.reports} reports{item.flags.length > 0 && ` · ${item.flags.join(", ")}`}
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="destructive" onClick={() => void hide(item.postId)}>Hide post</Button>
              {item.reports > 0 && <Button size="sm" variant="outline" onClick={() => void resolve(item.postId)}>Close reports</Button>}
            </div>
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={() => void scan()}>Check votes now</Button>
        {downvoted.map((burst) => (
          <p key={burst.postId} className="text-xs text-muted-foreground">Sudden downvotes to review: {burst.postId}</p>
        ))}
        <div className="space-y-2">
          <h4 className="text-sm font-medium">Record verified work</h4>
          {field("userId", "Member ID")}
          {field("domain", "Field, for example coding")}
          {field("sourceId", "What was checked")}
          {field("score", "Score from 0 to 1")}
          <Button size="sm" disabled={!form.userId || !form.domain || !form.sourceId} onClick={() => void record()}>Record</Button>
        </div>
      </CardContent>
    </Card>
  );
}
