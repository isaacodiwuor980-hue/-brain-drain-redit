import { useState } from "react";
import { Check, Contrast, Type as TypeIcon, Waves } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  applyDisplayPreferences,
  readDisplayPreferences,
  writeDisplayPreferences,
  type ContrastMode,
  type DisplayPreferences,
  type TextScale,
} from "@/lib/display-preferences";

interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  hint: string;
}

const TEXT_SCALE_OPTIONS: ChoiceOption<TextScale>[] = [
  { value: "default", label: "Default", hint: "100%" },
  { value: "large", label: "Larger", hint: "112.5%" },
];

const CONTRAST_OPTIONS: ChoiceOption<ContrastMode>[] = [
  { value: "default", label: "Default", hint: "Standard borders" },
  { value: "high", label: "Higher", hint: "Stronger borders and text" },
];

/**
 * Display & accessibility controls.
 *
 * Every option changes real rendering: `applyDisplayPreferences` writes the
 * matching attribute on <html> and the rules in index.css act on it. The choices
 * are stored on this device only, which the copy says out loud.
 */
export function DisplayPreferencesCard() {
  const [preferences, setPreferences] = useState<DisplayPreferences>(() =>
    readDisplayPreferences(),
  );
  const [stored, setStored] = useState(true);

  const update = (patch: Partial<DisplayPreferences>) => {
    const result = writeDisplayPreferences(patch);
    applyDisplayPreferences(result.preferences);
    setPreferences(result.preferences);
    setStored(result.stored);
  };

  return (
    <div className="space-y-6 border-t pt-6">
      <div>
        <h3 className="text-sm font-medium mb-1">Display &amp; accessibility</h3>
        <p className="text-xs text-muted-foreground">
          Applies to MindSpool on this device. Stored in this browser, not on your account.
        </p>
      </div>

      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <label
            htmlFor="a11y-reduce-motion"
            className="text-sm font-medium flex items-center gap-2"
          >
            <Waves className="w-4 h-4 text-primary" aria-hidden="true" /> Reduce motion
          </label>
          <p id="a11y-reduce-motion-hint" className="text-xs text-muted-foreground">
            Turns off animations and transitions.
          </p>
        </div>
        <Switch
          id="a11y-reduce-motion"
          aria-describedby="a11y-reduce-motion-hint"
          checked={preferences.reduceMotion}
          onCheckedChange={(value) => update({ reduceMotion: value })}
        />
      </div>

      <div className="space-y-2">
        <div className="space-y-0.5">
          <span className="text-sm font-medium flex items-center gap-2" id="a11y-text-scale-label">
            <TypeIcon className="w-4 h-4 text-primary" aria-hidden="true" /> Text size
          </span>
          <p className="text-xs text-muted-foreground">Scales every size in the app together.</p>
        </div>
        <div
          role="group"
          aria-labelledby="a11y-text-scale-label"
          className="grid grid-cols-2 gap-2"
        >
          {TEXT_SCALE_OPTIONS.map((option) => {
            const active = preferences.textScale === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => update({ textScale: option.value })}
                className={cn(
                  "rounded-xl border p-3 text-left transition-colors",
                  active ? "border-primary bg-primary/5" : "border-border/60 hover:bg-muted/40",
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  {option.label}
                  {active && <Check className="w-3.5 h-3.5 text-primary" aria-hidden="true" />}
                </span>
                <span className="text-xs text-muted-foreground">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <div className="space-y-0.5">
          <span className="text-sm font-medium flex items-center gap-2" id="a11y-contrast-label">
            <Contrast className="w-4 h-4 text-primary" aria-hidden="true" /> Contrast
          </span>
          <p className="text-xs text-muted-foreground">
            Strengthens borders and secondary text for easier reading.
          </p>
        </div>
        <div role="group" aria-labelledby="a11y-contrast-label" className="grid grid-cols-2 gap-2">
          {CONTRAST_OPTIONS.map((option) => {
            const active = preferences.contrast === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => update({ contrast: option.value })}
                className={cn(
                  "rounded-xl border p-3 text-left transition-colors",
                  active ? "border-primary bg-primary/5" : "border-border/60 hover:bg-muted/40",
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  {option.label}
                  {active && <Check className="w-3.5 h-3.5 text-primary" aria-hidden="true" />}
                </span>
                <span className="text-xs text-muted-foreground">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      {!stored && (
        <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
          This browser blocked local storage, so the choice applies until you reload and is not
          saved.
        </p>
      )}
    </div>
  );
}
