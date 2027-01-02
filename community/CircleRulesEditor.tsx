import { useEffect, useState } from "react";
import { BookText, Plus, Trash2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  ACTIONS,
  MAX_CHECKS,
  MAX_RULES,
  MODERATION_CHANGED_EVENT,
  TRIGGERS,
  evaluatePost,
  hasActivePause,
  liftPauses,
  loadModeration,
  saveModeration,
  type ActionId,
  type AutoModCheck,
  type CircleModeration,
  type TriggerId,
} from "@/lib/circle-automod";

const SELECT =
  "h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function useCircleModeration(circleId: string) {
  const [config, setConfig] = useState<CircleModeration>(() => loadModeration(circleId));
  useEffect(() => {
    const reload = () => setConfig(loadModeration(circleId));
    reload();
    window.addEventListener(MODERATION_CHANGED_EVENT, reload);
    return () => window.removeEventListener(MODERATION_CHANGED_EVENT, reload);
  }, [circleId]);
  return config;
}

/** The rules as members read them. */
export function CircleRulesList({ circleId }: { circleId: string }) {
  const { rules } = useCircleModeration(circleId);
  return (
    <section className="space-y-2" aria-label="Circle rules">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <BookText className="h-4 w-4 text-primary" /> Circle rules
      </h3>
      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">No rules yet.</p>
      ) : (
        <ol className="divide-y rounded-[16px] border">
          {rules.map((rule, index) => (
            <li key={rule.id} className="flex gap-3 p-3">
              <span className="text-sm font-semibold text-muted-foreground">{index + 1}</span>
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{rule.title}</p>
                {rule.details && <p className="mt-0.5 break-words text-xs text-muted-foreground">{rule.details}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function useSave(circleId: string) {
  const { toast } = useToast();
  return (next: CircleModeration, title: string) => {
    if (saveModeration(circleId, next)) toast({ title });
    else toast({ title: "Not saved", description: "This browser is blocking storage.", variant: "destructive" });
  };
}

export function CircleRulesEditor({ circleId }: { circleId: string }) {
  const config = useCircleModeration(circleId);
  const save = useSave(circleId);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim() || config.rules.length >= MAX_RULES) return;
    save(
      { ...config, rules: [...config.rules, { id: crypto.randomUUID(), title: title.trim(), details: details.trim() }] },
      "Rule added",
    );
    setTitle("");
    setDetails("");
  };

  return (
    <div className="space-y-4">
      {config.rules.length > 0 && (
        <ol className="divide-y rounded-[16px] border">
          {config.rules.map((rule, index) => (
            <li key={rule.id} className="flex items-start gap-3 p-3">
              <span className="pt-2 text-sm font-semibold text-muted-foreground">{index + 1}</span>
              <div className="min-w-0 flex-1 pt-2">
                <p className="break-words text-sm font-medium">{rule.title}</p>
                {rule.details && <p className="mt-0.5 break-words text-xs text-muted-foreground">{rule.details}</p>}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-10 w-10 shrink-0 rounded-full"
                aria-label={`Delete rule ${rule.title}`}
                onClick={() => {
                  const linked = config.checks.filter((check) => check.ruleId === rule.id).length;
                  if (linked && !window.confirm(`Delete this rule and its ${linked} automatic check(s)?`)) return;
                  save(
                    {
                      rules: config.rules.filter((item) => item.id !== rule.id),
                      checks: config.checks.filter((check) => check.ruleId !== rule.id),
                    },
                    "Rule deleted",
                  );
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ol>
      )}
      {config.rules.length < MAX_RULES && (
        <form onSubmit={add} className="space-y-2">
          <Input aria-label="Rule title" placeholder="Rule, for example: No adverts" maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} className="h-11 rounded-xl" />
          <Textarea aria-label="Rule details" placeholder="What it means (optional)" maxLength={500} rows={2} value={details} onChange={(e) => setDetails(e.target.value)} className="rounded-xl" />
          <Button type="submit" className="h-11 w-full rounded-xl" disabled={!title.trim()}>
            <Plus className="mr-1.5 h-4 w-4" /> Add rule
          </Button>
        </form>
      )}
    </div>
  );
}

const describeCheck = (check: AutoModCheck) => {
  const trigger = TRIGGERS.find((item) => item.id === check.trigger)!;
  const action = ACTIONS.find((item) => item.id === check.action)!;
  const value = trigger.input ? `: ${check.value}` : "";
  const days = check.action === "pause" ? ` (${check.days})` : "";
  return `If ${trigger.label}${value}, then ${action.label}${days}.`;
};

export function CircleAutoModerator({ circleId, onAddRule }: { circleId: string; onAddRule: () => void }) {
  const config = useCircleModeration(circleId);
  const save = useSave(circleId);
  const [trigger, setTrigger] = useState<TriggerId>("link");
  const [value, setValue] = useState("");
  const [action, setAction] = useState<ActionId>("block");
  const [days, setDays] = useState("3");
  const [ruleId, setRuleId] = useState("");
  const [sample, setSample] = useState("");

  const input = TRIGGERS.find((item) => item.id === trigger)!.input;
  const linkedRule = config.rules.find((rule) => rule.id === ruleId) ?? config.rules[0];
  const valueOk = !input || (input === "number" ? Number(value) >= 1 : value.trim().length > 0);
  const daysOk = action !== "pause" || (Number(days) >= 1 && Number(days) <= 365);

  if (config.rules.length === 0) {
    return (
      <div className="space-y-3 rounded-[16px] border border-dashed p-5">
        <p className="text-sm">Write a rule first. Every automatic check points to a rule, so people are told why.</p>
        <Button type="button" className="h-11 w-full rounded-xl" onClick={onAddRule}>Write a rule</Button>
      </div>
    );
  }

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    if (!linkedRule || !valueOk || !daysOk || config.checks.length >= MAX_CHECKS) return;
    const check: AutoModCheck = {
      id: crypto.randomUUID(),
      ruleId: linkedRule.id,
      trigger,
      value: input ? value.trim() : "",
      action,
      days: action === "pause" ? Math.floor(Number(days)) : 0,
      enabled: true,
    };
    save({ ...config, checks: [...config.checks, check] }, "Check added");
    setValue("");
  };

  const paused = hasActivePause(circleId);

  // Tries the checks on sample text without recording or pausing anything.
  const verdict = sample.trim() ? evaluatePost(config, { text: sample, now: 0, history: [] }) : null;

  return (
    <div className="space-y-5">
      {paused && (
        <div className="flex items-center justify-between gap-3 rounded-[16px] border border-amber-500/40 p-3">
          <p className="text-sm">Posting is paused by a check.</p>
          <Button type="button" variant="outline" className="h-10 shrink-0 rounded-full" onClick={() => liftPauses(circleId)}>
            Lift pause
          </Button>
        </div>
      )}
      {config.checks.length > 0 && (
        <ul className="divide-y rounded-[16px] border">
          {config.checks.map((check) => (
            <li key={check.id} className="flex items-center gap-2 p-3">
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm">{describeCheck(check)}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">Rule: {config.rules.find((rule) => rule.id === check.ruleId)?.title}</p>
              </div>
              <Switch
                aria-label={`Use this check: ${describeCheck(check)}`}
                checked={check.enabled}
                onCheckedChange={(enabled) =>
                  save({ ...config, checks: config.checks.map((item) => (item.id === check.id ? { ...item, enabled } : item)) }, enabled ? "Check on" : "Check off")
                }
              />
              <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 rounded-full" aria-label="Delete check" onClick={() => save({ ...config, checks: config.checks.filter((item) => item.id !== check.id) }, "Check deleted")}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={add} className="space-y-3 rounded-[16px] border p-4">
        <h4 className="flex items-center gap-1.5 text-sm font-semibold"><Zap className="h-4 w-4 text-primary" /> New check</h4>
        <label className="block space-y-1 text-xs font-semibold uppercase text-muted-foreground">
          If
          <select className={`${SELECT} font-normal normal-case text-foreground`} value={trigger} onChange={(e) => { setTrigger(e.target.value as TriggerId); setValue(""); }}>
            {TRIGGERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        {input && (
          <Input
            aria-label={input === "number" ? "Number" : "Words, separated by commas"}
            placeholder={input === "number" ? "For example 24" : "Words, separated by commas"}
            type={input === "number" ? "number" : "text"}
            min={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-11 rounded-xl"
          />
        )}
        <label className="block space-y-1 text-xs font-semibold uppercase text-muted-foreground">
          Then
          <select className={`${SELECT} font-normal normal-case text-foreground`} value={action} onChange={(e) => setAction(e.target.value as ActionId)}>
            {ACTIONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        {action === "pause" && (
          <Input aria-label="Days to pause" type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} className="h-11 rounded-xl" />
        )}
        <label className="block space-y-1 text-xs font-semibold uppercase text-muted-foreground">
          Because of the rule
          <select className={`${SELECT} font-normal normal-case text-foreground`} value={linkedRule?.id ?? ""} onChange={(e) => setRuleId(e.target.value)}>
            {config.rules.map((rule) => <option key={rule.id} value={rule.id}>{rule.title}</option>)}
          </select>
        </label>
        <Button type="submit" className="h-11 w-full rounded-xl" disabled={!valueOk || !daysOk || config.checks.length >= MAX_CHECKS}>Add check</Button>
      </form>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Try it</h4>
        <Textarea aria-label="Sample post" placeholder="Type a sample post to see what happens" rows={2} value={sample} onChange={(e) => setSample(e.target.value)} className="rounded-xl" />
        {verdict && (
          <p role="status" className="text-sm">
            {verdict.outcome === "allow"
              ? "This would be posted."
              : `${verdict.outcome === "warn" ? "Posted with a reminder" : verdict.outcome === "pause" ? "Stopped, and posting paused" : "Stopped"}. ${verdict.reason} Rule: ${verdict.rule?.title}.`}
          </p>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        These checks apply to posts written on this device, including yours. Checking other members&apos; posts needs shared Circles, which are not switched on yet.
      </p>
    </div>
  );
}
