import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { fetchMatchPreferences, saveMatchPreferences } from "@/lib/match-signals";
import {
  DNA_QUESTIONS,
  MATCH_LANGUAGES,
  MAX_LANGUAGES,
  type DnaAnswers,
  type MatchLanguage,
} from "@/lib/mutual-match/preferences";

/** Stays hidden until the server can store these choices. */
export function MatchPreferencesRow({ ownerId }: { ownerId: string }) {
  const { toast } = useToast();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [languages, setLanguages] = useState<MatchLanguage[]>([]);
  const [dna, setDna] = useState<DnaAnswers>({});

  useEffect(() => {
    let live = true;
    fetchMatchPreferences(ownerId).then((saved) => {
      if (!live || !saved) return;
      setLanguages(saved.languages);
      setDna(saved.dna);
      setReady(true);
    });
    return () => { live = false; };
  }, [ownerId]);

  if (!ready) return null;

  const toggle = (code: MatchLanguage) => setLanguages((current) =>
    current.includes(code) ? current.filter((item) => item !== code) : [...current, code].slice(0, MAX_LANGUAGES));

  const save = async () => {
    setBusy(true);
    const saved = await saveMatchPreferences(ownerId, { languages, dna });
    setBusy(false);
    toast(saved
      ? { title: "Saved", description: "Your matches now take this into account." }
      : { title: "Not saved", description: "Try again.", variant: "destructive" });
  };

  return (
    <div className="mt-4 space-y-4">
      <fieldset>
        <legend className="text-sm font-medium">Languages you speak (up to {MAX_LANGUAGES})</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {(Object.entries(MATCH_LANGUAGES) as [MatchLanguage, string][]).map(([code, name]) => (
            <Button
              key={code}
              type="button"
              size="sm"
              variant={languages.includes(code) ? "default" : "outline"}
              aria-pressed={languages.includes(code)}
              disabled={busy || (!languages.includes(code) && languages.length >= MAX_LANGUAGES)}
              onClick={() => toggle(code)}
            >
              {name}
            </Button>
          ))}
        </div>
      </fieldset>
      <div className="space-y-3">
        <p className="text-sm font-medium">Friendship DNA</p>
        <p className="text-xs text-muted-foreground">
          Optional. Your own answers, never guessed. Only used to rank matches, and deleted if you turn matching off.
        </p>
        {DNA_QUESTIONS.map((question) => (
          <label key={question.id} className="block text-sm">
            <span className="text-muted-foreground">{question.label}</span>
            <select
              className="mt-1 block w-full rounded-md border bg-background p-2"
              value={dna[question.id] ?? ""}
              disabled={busy}
              onChange={(event) => setDna((current) => {
                const next = { ...current };
                if (event.target.value) next[question.id] = event.target.value;
                else delete next[question.id];
                return next;
              })}
            >
              <option value="">No answer</option>
              {Object.entries(question.options).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save matching preferences"}
      </Button>
    </div>
  );
}
