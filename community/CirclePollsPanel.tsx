import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { createCirclePoll, listCirclePolls, voteCirclePoll } from "@/lib/api/circle-polls";

/** Circle polls. Renders nothing until the server has polls switched on. */
export function CirclePollsPanel({ circleId, ownerId }: { circleId: string; ownerId: string }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const queryKey = ["circle-polls", circleId, ownerId];
  const [isCreating, setIsCreating] = useState(false);
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);

  const { data: polls } = useQuery({ queryKey, queryFn: () => listCirclePolls(circleId, ownerId), retry: false });
  const onError = (error: unknown) =>
    toast({ title: "Poll not saved", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
  const refresh = () => client.invalidateQueries({ queryKey });

  const create = useMutation({
    mutationFn: (filled: string[]) => createCirclePoll(circleId, ownerId, question.trim(), filled),
    onSuccess: () => {
      setIsCreating(false);
      setQuestion("");
      setOptions(["", ""]);
      return refresh();
    },
    onError,
  });
  const vote = useMutation({
    mutationFn: (input: { pollId: string; option: number }) => voteCirclePoll(circleId, ownerId, input.pollId, input.option),
    onSuccess: refresh,
    onError,
  });

  if (!polls) return null;
  const filled = options.map((option) => option.trim()).filter(Boolean);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (question.trim().length >= 3 && filled.length >= 2) create.mutate(filled);
  };

  return (
    <section aria-label="Polls" className="space-y-3 rounded-[16px] border bg-card p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Polls</h3>
        <Button type="button" size="sm" variant="ghost" aria-expanded={isCreating} onClick={() => setIsCreating((open) => !open)}>
          {isCreating ? "Cancel" : "New poll"}
        </Button>
      </div>
      {isCreating && (
        <form onSubmit={submit} className="space-y-2">
          <Input aria-label="Poll question" placeholder="Your question" maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} />
          {options.map((option, index) => (
            <Input key={index} aria-label={`Option ${index + 1}`} placeholder={`Option ${index + 1}`} maxLength={100} value={option}
              onChange={(e) => setOptions(options.map((value, i) => (i === index ? e.target.value : value)))} />
          ))}
          <div className="flex justify-between">
            <Button type="button" size="sm" variant="ghost" disabled={options.length >= 6} onClick={() => setOptions([...options, ""])}>Add option</Button>
            <Button type="submit" size="sm" disabled={create.isPending || question.trim().length < 3 || filled.length < 2}>Publish poll</Button>
          </div>
        </form>
      )}
      {polls.length === 0 && !isCreating && <p className="text-xs text-muted-foreground">No polls yet.</p>}
      {polls.map((poll) => {
        const total = poll.totals?.reduce((sum, count) => sum + count, 0) ?? 0;
        return (
          <div key={poll.id} className="space-y-1.5">
            <p className="text-sm font-medium">{poll.question}</p>
            {poll.options.map((option, index) => {
              const share = total && poll.totals ? Math.round((poll.totals[index] / total) * 100) : null;
              return (
                <button key={index} type="button" aria-pressed={poll.myChoice === index} disabled={vote.isPending}
                  onClick={() => vote.mutate({ pollId: poll.id, option: index })}
                  className={`flex w-full justify-between gap-3 rounded-xl border px-3 py-2 text-left text-[13px] ${poll.myChoice === index ? "border-primary bg-primary/15" : "border-border/60"}`}>
                  <span className="min-w-0 break-words">{option}</span>
                  {share !== null && <span className="shrink-0 tabular-nums">{share}%</span>}
                </button>
              );
            })}
            {poll.totals && <p className="text-[11px] text-muted-foreground">{total} {total === 1 ? "vote" : "votes"}</p>}
          </div>
        );
      })}
    </section>
  );
}
