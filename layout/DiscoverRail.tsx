import { BrainCircuit, Library, Search, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { triggerHaptic } from "@/lib/device";
import { useDeviceBrains } from "@/hooks/use-device-brains";

interface DiscoverRailProps {
  /** Programmatic navigation that still goes through the unsaved-changes gate. */
  onNavigate: (href: string) => void;
}

/**
 * Desktop Discover rail.
 *
 * Every row here is either a real destination or real device data. Earlier
 * versions hard-coded two lists — brains from invented authors, and invented
 * people with a made-up presence — which read as live product data. The rail now
 * lists the signed-in account's own newest Brains, which is the only thing this
 * client can actually prove it has.
 */
export function DiscoverRail({ onNavigate }: DiscoverRailProps) {
  const { brains } = useDeviceBrains();

  return (
    <aside
      aria-label="Discover"
      className="hidden xl:flex w-80 flex-col border-l border-border/50 bg-background sticky top-0 h-screen z-10 p-5 overflow-y-auto gap-5"
    >
      {/* Quick Search Shortcut Launcher */}
      <button
        type="button"
        onClick={() => {
          triggerHaptic("selection");
          // Open the command palette in place (search across brains, Circles and
          // pages). The "/" and ⌘K shortcuts do the same.
          window.dispatchEvent(new CustomEvent("bd:open-palette"));
        }}
        aria-keyshortcuts="Control+K Meta+K /"
        aria-label="Quick search — Command K"
        className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-full bg-card/60 hover:bg-card border border-border/50 hover:border-border text-muted-foreground hover:text-foreground text-xs transition-all shadow-none group cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          <Search className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
          <span className="font-medium">Quick search...</span>
        </div>
        <div className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-muted border border-border/40 text-muted-foreground group-hover:text-foreground">
            ⌘K
          </kbd>
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-muted border border-border/40 text-muted-foreground group-hover:text-foreground">
            /
          </kbd>
        </div>
      </button>

      <div className="space-y-5">
        <div className="bg-card/40 border border-border/40 p-4 rounded-[16px] space-y-4 hover:border-border/60 transition-colors">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-foreground tracking-tight">Explore Circles</h3>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Join focused spaces for shared interests, knowledge and collaboration.
            </p>
          </div>
          <Button
            className="w-full justify-center gap-2"
            variant="secondary"
            onClick={() => onNavigate("/community")}
          >
            <Users className="w-4 h-4" />
            Browse Circles
          </Button>
        </div>

        <div className="bg-card/40 border border-border/40 p-4 rounded-[16px] space-y-4 hover:border-border/60 transition-colors">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-foreground tracking-tight">Find people</h3>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Search public profiles that opted into discovery. Following stays paused until its
              release gates open.
            </p>
          </div>
          <Button
            className="w-full justify-center gap-2"
            variant="secondary"
            onClick={() => onNavigate("/search?tab=people")}
          >
            <UserPlus className="w-4 h-4" /> Search people
          </Button>
        </div>

        <div className="bg-card/40 border border-border/40 p-4 rounded-[16px] space-y-4 hover:border-border/60 transition-colors">
          <h3 className="text-sm font-bold text-foreground tracking-tight">Your Library</h3>
          {brains.length === 0 ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              No brains on this device yet. Brains you build stay on this device until they are
              synced.
            </p>
          ) : (
            <div className="space-y-3">
              {brains.map((brain) => (
                <button
                  key={brain.id}
                  type="button"
                  onClick={() => onNavigate(`/library?brainId=${encodeURIComponent(brain.id)}`)}
                  className="w-full text-left flex items-center gap-3 cursor-pointer group hover:bg-muted/40 focus-visible:bg-muted/40 p-2 -mx-2 rounded-xl transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]"
                >
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-primary/10 text-primary">
                    <BrainCircuit className="w-5 h-5" aria-hidden />
                  </div>
                  <div className="flex-1 overflow-hidden">
                    <div className="text-sm font-semibold truncate group-hover:text-primary text-foreground">
                      {brain.title}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">{brain.category}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
          <Button
            className="w-full justify-center gap-2"
            variant="secondary"
            onClick={() => onNavigate("/library?workspace=device")}
          >
            <Library className="w-4 h-4" />
            Open Library
          </Button>
        </div>
      </div>
    </aside>
  );
}
