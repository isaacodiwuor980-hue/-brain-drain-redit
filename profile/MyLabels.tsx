/** The signed-in person's own labels, with the choice to show each on their profile. */
import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth/AuthContext";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Link } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { env } from "@/lib/env";
import { isGuestUser } from "@/lib/user-data";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";

interface Visibility { showExpertise: boolean; showSocialStyle: boolean }
interface MyLabelsResponse {
  expertise: { domain: string; level: string; label: string; verifiedEvidence: number; missing: string[] }[];
  socialStyle: string | null;
  visibility: Visibility;
}

interface Call { postId: string; excerpt: string; reasons: string[] }

export function MyLabels() {
  const { user } = useAuth();
  const { toast } = useToast();
  const ownerId = user?.uid ?? user?.id ?? null;
  const enabled = Boolean(env.apiEnabled && ownerId && !isGuestUser(user));
  const [loaded, setLoaded] = useState<{ ownerId: string; data: MyLabelsResponse } | null>(null);
  const [saving, setSaving] = useState(false);
  const [calls, setCalls] = useState<{ ownerId: string; list: Call[] } | null>(null);
  const auth = async () => ({ Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` });

  useEffect(() => {
    if (!enabled || !ownerId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const headers = { Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` };
        const data = await api.get<MyLabelsResponse>("/api/me/labels", { headers, signal: controller.signal, retries: 0 });
        if (!controller.signal.aborted) setLoaded({ ownerId, data });
        if (!data.expertise?.length) return;
        const open = await api.get<{ calls: Call[] }>("/api/me/knowledge-calls", { headers, signal: controller.signal, retries: 0 });
        if (!controller.signal.aborted && Array.isArray(open.calls)) setCalls({ ownerId, list: open.calls });
      } catch {
        // Unavailable labels hide the card; nothing is guessed.
      }
    })();
    return () => controller.abort();
  }, [enabled, ownerId]);

  // Tagged with its owner so one account never sees another's after a switch.
  const data = enabled && loaded?.ownerId === ownerId ? loaded.data : null;
  const openCalls = enabled && calls?.ownerId === ownerId ? calls.list : [];
  const save = async (visibility: Visibility) => {
    if (!ownerId || !data) return;
    setSaving(true);
    try {
      await api.request<Visibility>("/api/me/labels/visibility", { method: "PUT", json: visibility, headers: await auth() });
      setLoaded({ ownerId, data: { ...data, visibility } });
    } catch {
      toast({ title: "Not saved", description: "Your label visibility was not changed.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (!data?.visibility || !Array.isArray(data.expertise)) return null;
  const { expertise, socialStyle, visibility } = data;
  const toggle = (key: keyof Visibility, label: string) => (
    <label className="flex items-center justify-between gap-3 text-sm">
      {label}
      <Switch checked={visibility[key]} disabled={saving} onCheckedChange={(on) => void save({ ...visibility, [key]: on })} />
    </label>
  );

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <h3 className="text-sm font-medium">Your labels</h3>
        {expertise.length === 0 && !socialStyle && (
          <p className="text-sm text-muted-foreground">
            No labels yet. Expertise comes from verified work over time; social style comes from the personality test.
          </p>
        )}
        {expertise.map((item) => (
          <div key={item.domain}>
            <Badge variant={item.level === "expert" ? "default" : "secondary"}>{item.label}</Badge>
            <p className="text-xs text-muted-foreground mt-1">
              {item.verifiedEvidence} verified items.
              {item.missing.length > 0 && ` ${item.level === "expert" ? "Needed" : "Still needed for expert"}: ${item.missing.join(", ")}.`}
            </p>
          </div>
        ))}
        {openCalls.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-sm font-medium">Questions that could use your knowledge</h4>
            {openCalls.map((call) => (
              <Link key={call.postId} href={`/?postId=${encodeURIComponent(call.postId)}`} className="block rounded-md border p-2 text-sm">
                {call.excerpt}
                <span className="block text-xs text-muted-foreground">{call.reasons.join(" ")}</span>
              </Link>
            ))}
          </div>
        )}
        {socialStyle && <Badge variant="outline">{socialStyle} (from your test)</Badge>}
        {toggle("showExpertise", "Allow expertise on my profile")}
        {toggle("showSocialStyle", "Allow social style on my profile")}
        <p className="text-xs text-muted-foreground">Profile display is not switched on yet. Your choice is saved for when it is.</p>
      </CardContent>
    </Card>
  );
}
