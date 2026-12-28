import { useLocation } from "wouter";
import { cleanUsernameHandle, splitRichTextSegments } from "@/lib/tagging";
import type { TaggedPersonRef } from "@/lib/types";

interface TaggedTextProps {
  text: string;
  mentions?: TaggedPersonRef[];
  className?: string;
}

/**
 * Safely renders text with clickable `@mention` and `#hashtag` links (no HTML
 * injection). Clicking `@user` navigates to that user's profile when their real
 * user ID is attached, or searches for `@user` otherwise; clicking `#tag`
 * navigates to `/search?q=...`.
 */
export function TaggedText({ text, mentions = [], className }: TaggedTextProps) {
  const [, setLocation] = useLocation();
  const segments = splitRichTextSegments(text);

  if (segments.length === 0) return <span className={className}>{text}</span>;

  const mentionByHandle = new Map<string, TaggedPersonRef>();
  for (const m of mentions) {
    const clean = cleanUsernameHandle(m.username);
    if (clean) mentionByHandle.set(clean.toLowerCase(), m);
  }

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.type === "mention") {
          const resolved = mentionByHandle.get(seg.handle.toLowerCase());
          const href = resolved?.id
            ? `/profile?userId=${encodeURIComponent(resolved.id)}`
            : `/search?q=${encodeURIComponent(`@${seg.handle}`)}`;
          return (
            <button
              key={`${idx}-${seg.value}`}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLocation(href);
              }}
              className="inline text-primary font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded px-0.5"
            >
              {seg.value}
            </button>
          );
        }
        if (seg.type === "hashtag") {
          const href = `/search?q=${encodeURIComponent(seg.tag)}`;
          return (
            <button
              key={`${idx}-${seg.value}`}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLocation(href);
              }}
              className="inline text-primary font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded px-0.5"
            >
              {seg.value}
            </button>
          );
        }
        return <span key={idx}>{seg.value}</span>;
      })}
    </span>
  );
}
