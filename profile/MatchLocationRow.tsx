import { useState } from "react";
import { MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { shareApproximateLocation } from "@/lib/match-signals";

/** Opt-in "people near me": nothing is read until the button is tapped. */
export function MatchLocationRow({ ownerId }: { ownerId: string }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const share = async () => {
    setBusy(true);
    try {
      await shareApproximateLocation(ownerId);
      toast({ title: "Location saved", description: "Matches near you now rank higher." });
    } catch (error) {
      toast({
        title: "Location not saved",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        Rank people near you higher. Only an approximate map area is stored, never your exact position.
      </p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void share()}>
        <MapPin className="mr-2 h-4 w-4" aria-hidden="true" />
        {busy ? "Saving…" : "Use my location"}
      </Button>
    </div>
  );
}
