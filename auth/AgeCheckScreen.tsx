import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { birthdayError, MIN_SIGNUP_AGE } from "@/lib/signup-validation";

interface AgeCheckScreenProps {
  onConfirm: (birthday: string) => Promise<void>;
  onSignOut: () => Promise<void> | void;
}

/**
 * Shown to a signed-in account with no valid birthday. The sign-up wizard asks
 * for one, but accounts made before the sign-up form asked (or through another route) have not passed it.
 */
export function AgeCheckScreen({ onConfirm, onSignOut }: AgeCheckScreenProps) {
  const [birthday, setBirthday] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !agreed) return;
    const issue = birthdayError(birthday);
    setError(issue);
    if (issue) return;
    setBusy(true);
    try {
      await onConfirm(birthday);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-6 text-foreground">
      <form onSubmit={submit} noValidate className="w-full max-w-md space-y-4 rounded-2xl border bg-card p-8">
        <h1 className="text-xl font-bold">One more step</h1>
        <p className="text-sm text-muted-foreground">
          You must be at least {MIN_SIGNUP_AGE} to use MindSpool. Your birthday is not shown publicly.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="age-check-birthday">Birthday</Label>
          <Input
            id="age-check-birthday"
            type="date"
            min="1900-01-01"
            max={new Date().toISOString().slice(0, 10)}
            value={birthday}
            onChange={(event) => setBirthday(event.target.value)}
            disabled={busy}
          />
        </div>
        <label className="flex items-start gap-3 text-xs text-muted-foreground">
          <Checkbox checked={agreed} onCheckedChange={(value) => setAgreed(value === true)} disabled={busy} />
          <span>
            I agree to the{" "}
            <a className="text-primary hover:underline" href="/terms-of-service.html" target="_blank" rel="noreferrer">
              Terms of Service
            </a>{" "}
            and{" "}
            <a className="text-primary hover:underline" href="/privacy-policy.html" target="_blank" rel="noreferrer">
              Privacy Policy
            </a>
            .
          </span>
        </label>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <Button type="submit" className="w-full" disabled={busy || !agreed}>
          {busy ? "Saving…" : "Continue"}
        </Button>
        <Button type="button" variant="ghost" className="w-full" onClick={() => void onSignOut()} disabled={busy}>
          Log out
        </Button>
      </form>
    </div>
  );
}
