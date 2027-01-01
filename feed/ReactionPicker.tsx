import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { POST_TIERS } from "@/lib/post-tiers";
import type { WeightedVoteDirection, WeightedVoteTier } from "@/lib/api/weighted-votes";

/** Original MindSpool reaction marks, one per weight. */
const ART: Record<WeightedVoteTier, { from: string; to: string; glyph: ReactNode }> = {
  mouth: {
    from: "#38bdf8", to: "#2563eb",
    glyph: <><path d="M9 12h15a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-7l-5 4v-4H9a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3Z" fill="#fff" /><path d="M29 11c2 1.5 3 3.5 3 6s-1 4.5-3 6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" /></>,
  },
  lunch: {
    from: "#fbbf24", to: "#ea580c",
    glyph: <><path d="M8 20h24c0 7-5.4 11-12 11S8 27 8 20Z" fill="#fff" /><path d="M15 15c-2-2 2-3 0-6m5 6c-2-2 2-3 0-6m5 6c-2-2 2-3 0-6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" /></>,
  },
  house: {
    from: "#34d399", to: "#047857",
    glyph: <><path d="M7 19 20 8l13 11h-3.5v12h-19V19Z" fill="#fff" /><rect x="17" y="22" width="6" height="9" rx="1.5" fill="#047857" /></>,
  },
  life: {
    from: "#fb7185", to: "#be123c",
    glyph: <><path d="M20 32S7 24.5 7 16a7 7 0 0 1 13-3.6A7 7 0 0 1 33 16c0 8.5-13 16-13 16Z" fill="#fff" /><path d="M10 19h6l2.5-4 3.5 8 2.5-4H30" fill="none" stroke="#be123c" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></>,
  },
};

export function ReactionIcon({ tier, className = "h-11 w-11" }: { tier: WeightedVoteTier; className?: string }) {
  const { from, to, glyph } = ART[tier];
  const gradient = `reaction-${tier}`;
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
      <circle cx="20" cy="20" r="20" fill={`url(#${gradient})`} />
      {glyph}
    </svg>
  );
}

interface ReactionPickerProps {
  direction: WeightedVoteDirection;
  disabled: boolean;
  onPick: (tier: WeightedVoteTier, event: MouseEvent<HTMLButtonElement>) => void;
  onClose: () => void;
}

/** The four weights, popping out above the vote buttons. */
export function ReactionPicker({ direction, disabled, onPick, onClose }: ReactionPickerProps) {
  const root = useRef<HTMLDivElement>(null);
  const title = direction === "upvote" ? "Support this post" : "Challenge this post";

  // Held in a ref so a re-rendering parent doesn't move focus again.
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    root.current?.querySelector("button")?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close.current(); };
    const onPointer = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) close.current();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      opener?.focus?.();
    };
  }, []);

  return (
    <div
      ref={root}
      role="dialog"
      aria-label={title}
      className="absolute bottom-full left-0 z-30 mb-2 w-max max-w-full origin-bottom-left rounded-3xl border border-border bg-popover p-2 shadow-2xl motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-75 motion-safe:slide-in-from-bottom-2"
    >
      <p className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground">{title}</p>
      <div className="flex gap-1">
        {POST_TIERS.map(({ tier, label, description, shown }) => (
          <button
            key={tier}
            type="button"
            disabled={disabled}
            title={description}
            aria-label={`${label}: ${description}, weight ${shown}`}
            onClick={(event) => onPick(tier as WeightedVoteTier, event)}
            className="group flex w-16 flex-col items-center gap-1 rounded-2xl p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <ReactionIcon tier={tier as WeightedVoteTier} className="h-11 w-11 transition-transform duration-150 group-hover:-translate-y-1 group-hover:scale-125 group-focus-visible:scale-125 group-active:scale-95" />
            <span className="text-xs font-semibold">{label}</span>
            <span className="text-[10px] leading-none text-muted-foreground">{shown}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
