import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useWeightedAgreement } from "@/hooks/use-weighted-agreement";
import type { AgreementChoice, AgreementTarget } from "@/lib/api/agreement";

interface WeightedAgreementControlProps {
  target: AgreementTarget;
  compact?: boolean;
}

const TIERS: Array<{ value: AgreementChoice["tier"]; label: string; percent: string; description: string }> = [
  { value: "life", label: "Life", percent: "100%", description: "Strongly agree or disagree" },
  { value: "house", label: "House", percent: "75%", description: "Fairly confident" },
  { value: "lunch", label: "Lunch", percent: "50%", description: "Uncertain / balanced view" },
  { value: "mouth", label: "Mouth", percent: "25%", description: "Light agreement or disagreement" },
];

export function WeightedAgreementControl({ target, compact = false }: WeightedAgreementControlProps) {
  const agreement = useWeightedAgreement(target);
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<AgreementChoice["direction"]>("agree");
  const [tier, setTier] = useState<AgreementChoice["tier"]>("mouth");
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    setMessage(null);
    try {
      await agreement.save({ direction, tier });
      setOpen(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save your position.");
    }
  };

  const remove = async () => {
    setMessage(null);
    try {
      await agreement.remove();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not remove your position.");
    }
  };

  const selectedTier = agreement.reaction ? TIERS.find((item) => item.value === agreement.reaction?.tier) : null;

  if (agreement.isLoading) {
    return <span className="text-xs text-muted-foreground" aria-live="polite">Checking your position…</span>;
  }

  return (
    <div className={compact ? "min-w-0" : "w-full space-y-2"}>
      {agreement.reaction ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            Your private position: <strong>{agreement.reaction.direction === "agree" ? "Agree" : "Disagree"} · {selectedTier?.label} ({selectedTier?.percent})</strong>
          </span>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={agreement.isRemoving || !agreement.isOnline} onClick={() => void remove()}>
            {agreement.isRemoving ? "Removing…" : "Remove position"}
          </Button>
        </div>
      ) : agreement.pendingVerification ? (
        <div className="space-y-1">
          <p role="status" className="text-xs text-amber-700 dark:text-amber-300">Submission status is uncertain. Your choice was not automatically sent again.</p>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!agreement.isOnline} onClick={() => void agreement.verifyStatus()}>
            Check current status
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className={compact ? "h-7 px-2 text-xs" : "h-8 px-3 text-sm"}
          disabled={!agreement.isOnline}
          onClick={() => { setMessage(null); setOpen((value) => !value); }}
        >
          {agreement.isOnline ? "Weigh in" : "Connect to weigh in"}
        </Button>
      )}

      {open && !agreement.reaction && !agreement.pendingVerification && (
        <div className="mt-2 rounded-xl border border-border/70 p-3 space-y-3">
          <div className="text-xs font-semibold text-foreground">Choose your position</div>
          <div className="flex gap-2">
            <Button size="sm" variant={direction === "agree" ? "default" : "outline"} onClick={() => setDirection("agree")}>Agree</Button>
            <Button size="sm" variant={direction === "disagree" ? "default" : "outline"} onClick={() => setDirection("disagree")}>Disagree</Button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {TIERS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={tier === item.value}
                onClick={() => setTier(item.value)}
                className={`rounded-lg border p-2 text-left text-xs transition-colors ${tier === item.value ? "border-primary bg-primary/10" : "border-border hover:bg-muted"}`}
              >
                <span className="block font-semibold">{item.label} · {item.percent}</span>
                <span className="block text-muted-foreground">{item.description}</span>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">This is your selected agreement intensity, not a verified probability that the post is true. Your position is private; no vote totals are shown.</p>
          {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" disabled={agreement.isSaving || !agreement.isOnline} onClick={() => void save()}>
              {agreement.isSaving ? "Saving…" : "Submit position"}
            </Button>
          </div>
        </div>
      )}
      {message && !open && <p role="alert" className="text-xs text-destructive mt-1">{message}</p>}
    </div>
  );
}
