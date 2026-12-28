import { useState } from "react";
import { BrainCircuit, FileText, Link as LinkIcon, X } from "lucide-react";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Brain, MilestoneResource, Post } from "@/lib/types";
import { safeMissionLinkUrl } from "@/lib/mission-link";

interface Props {
  resources: MilestoneResource[];
  brains: Brain[];
  posts: Post[];
  onChange: (next: MilestoneResource[]) => Promise<unknown>;
}

const postLabel = (post: Post) => (post.title || post.content || "Untitled post").slice(0, 80);

/** Attach a brain, one of your posts, or a link to a single milestone. */
export function MilestoneResources({ resources, brains, posts, onChange }: Props) {
  const [picker, setPicker] = useState<MilestoneResource["kind"] | null>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState("");
  const [, navigate] = useLocation();

  const attach = async (resource: MilestoneResource) => {
    if (!resources.some((r) => r.kind === resource.kind && r.ref === resource.ref)) {
      await onChange([...resources, resource]);
    }
    setPicker(null);
    setUrl("");
  };

  const attachLink = async () => {
    const href = safeMissionLinkUrl(url.trim());
    if (!href) {
      setUrlError("Enter a full web address starting with http:// or https://");
      return;
    }
    setUrlError("");
    await attach({ kind: "link", ref: href, label: href.slice(0, 160) });
  };

  const tabs = [
    { kind: "brain", label: "Attach brain", icon: BrainCircuit },
    { kind: "post", label: "Attach post", icon: FileText },
    { kind: "link", label: "Link resource", icon: LinkIcon },
  ] as const;

  const options =
    picker === "brain"
      ? brains.map((b) => ({ ref: b.id, label: b.title.slice(0, 160) }))
      : posts.map((p) => ({ ref: p.id, label: postLabel(p) }));

  return (
    <div className="space-y-2">
      {resources.length > 0 && (
        <ul className="space-y-1">
          {resources.map((r) => (
            <li key={`${r.kind}:${r.ref}`} className="flex items-center gap-2 rounded-lg border border-border/50 px-2 py-1 text-sm">
              {r.kind === "link" ? (
                <a className="min-w-0 flex-1 truncate text-primary hover:underline" href={safeMissionLinkUrl(r.ref) ?? undefined} target="_blank" rel="noopener noreferrer">
                  {r.label}
                </a>
              ) : (
                <Link className="min-w-0 flex-1 truncate text-primary hover:underline" href={r.kind === "brain" ? `/library?brainId=${encodeURIComponent(r.ref)}` : "/profile"}>
                  {r.label}
                </Link>
              )}
              <button type="button" aria-label={`Remove ${r.label}`} className="p-1 text-muted-foreground hover:text-destructive" onClick={() => void onChange(resources.filter((x) => x !== r))}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        {tabs.map(({ kind, label, icon: Icon }) => (
          <Button key={kind} type="button" size="sm" variant={picker === kind ? "secondary" : "outline"} className="h-8 gap-1.5 text-xs" aria-expanded={picker === kind} onClick={() => setPicker(picker === kind ? null : kind)}>
            <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
          </Button>
        ))}
      </div>

      {(picker === "brain" || picker === "post") && (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border/50 p-2">
          {options.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {picker === "brain" ? "You have no brains yet." : "You have no posts yet."}
            </p>
          )}
          {options.map((o) => (
            <button key={o.ref} type="button" className="block w-full truncate rounded px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => void attach({ kind: picker, ...o })}>
              {o.label}
            </button>
          ))}
          {picker === "brain" && (
            <Button type="button" size="sm" variant="ghost" className="w-full text-xs" onClick={() => navigate("/library?create=brain")}>
              Create a new brain
            </Button>
          )}
        </div>
      )}

      {picker === "link" && (
        <div className="space-y-1">
          <div className="flex gap-2">
            <Input aria-label="Resource link" type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button type="button" size="sm" onClick={() => void attachLink()} disabled={!url.trim()}>Add</Button>
          </div>
          {urlError && <p role="alert" className="text-xs text-destructive">{urlError}</p>}
        </div>
      )}
    </div>
  );
}
