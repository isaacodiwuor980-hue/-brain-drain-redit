import { useRef, useState } from "react";
import { Input } from "@/ui/input";
import { useDailyChallenges } from "@/hooks/use-daily-challenges";
import { DailyChallenge } from "@/lib/extension-types";
import { Button } from "@/ui/button";
import { Badge } from "@/ui/badge";
import { Card } from "@/ui/card";
import {
  Flame,
  CheckCircle2,
  Clock,
  Sparkles,
  HelpCircle,
  Award,
  ChevronRight,
  ArrowLeft,
} from "lucide-react";
import { triggerHaptic } from "@/lib/device";
import { useToast } from "@/hooks/use-toast";
import {
  PRACTICE_LIMITS,
  emptyPracticeDraft,
  emptyPracticeQuestion,
  firstPracticeError,
  isEditablePracticeChallenge,
  toPracticeChallenge,
  toPracticeDraft,
  validatePracticeDraft,
  type PracticeErrors,
  type PracticeQuestionDraft,
} from "@/lib/practice-scenario";

export function DailyChallengesSection() {
  const {
    challenges,
    attempts,
    isLoading,
    submitAttempt,
    isSubmitting,
    createChallenge,
    updateChallenge,
    deleteChallenge,
  } = useDailyChallenges();
  const startedAt = useRef(0);
  const [creating, setCreating] = useState(false);
  const [editingChallengeId, setEditingChallengeId] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingBusyId, setDeletingBusyId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [questions, setQuestions] = useState<PracticeQuestionDraft[]>(emptyPracticeDraft);
  const [practiceErrors, setPracticeErrors] = useState<PracticeErrors>({});
  const [creatingBusy, setCreatingBusy] = useState(false);
  const { toast } = useToast();
  const [activeChallenge, setActiveChallenge] = useState<DailyChallenge | null>(null);
  const [currentScenarioIndex, setCurrentScenarioIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string>>({});
  const [showResults, setShowResults] = useState(false);
  const [attemptOutcome, setAttemptOutcome] = useState<{
    score: number;
    xpEarned: number;
    isSuccessful: boolean;
  } | null>(null);

  if (isLoading) {
    return (
      <div className="p-6 rounded-2xl border border-border/40 bg-card animate-pulse space-y-3">
        <div className="h-5 w-48 bg-muted rounded-md" />
        <div className="h-20 bg-muted/50 rounded-xl" />
      </div>
    );
  }

  const handleStartChallenge = (challenge: DailyChallenge) => {
    triggerHaptic("selection");
    // Timestamp is captured by the Start button handler, not during render.
    startedAt.current = Date.now();
    setActiveChallenge(challenge);
    setCurrentScenarioIndex(0);
    setSelectedAnswers({});
    setShowResults(false);
    setAttemptOutcome(null);
  };

  const handleSelectOption = (scenarioId: string, optionId: string) => {
    triggerHaptic("light");
    setSelectedAnswers((prev) => ({
      ...prev,
      [scenarioId]: optionId,
    }));
  };

  const handleNextOrSubmit = async () => {
    if (!activeChallenge) return;
    const currentScenario = activeChallenge.scenarios[currentScenarioIndex];
    if (!selectedAnswers[currentScenario.id]) return;

    if (currentScenarioIndex < activeChallenge.scenarios.length - 1) {
      triggerHaptic("selection");
      setCurrentScenarioIndex((prev) => prev + 1);
    } else {
      // Final submission
      try {
        const result = await submitAttempt({
          challengeId: activeChallenge.id,
          answers: selectedAnswers,
          timeSpentSeconds: Math.max(0, Math.round((Date.now() - startedAt.current) / 1000)),
        });

        triggerHaptic(result.isSuccessful ? "success" : "warning");
        setAttemptOutcome({
          score: result.score,
          xpEarned: result.xpEarned,
          isSuccessful: result.isSuccessful,
        });
        setShowResults(true);
      } catch (error) {
        toast({ title: "Couldn't submit attempt", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
      }
    }
  };

  const resetEditor = () => {
    setTitle("");
    setQuestions(emptyPracticeDraft());
    setPracticeErrors({});
    setEditingChallengeId(null);
    setCreating(false);
  };

  const openCreateEditor = () => {
    if (creating) {
      resetEditor();
      return;
    }
    setEditingChallengeId(null);
    setTitle("");
    setQuestions(emptyPracticeDraft());
    setPracticeErrors({});
    setCreating(true);
  };

  const openEditEditor = (challenge: DailyChallenge) => {
    const draft = toPracticeDraft(challenge);
    setEditingChallengeId(challenge.id);
    setTitle(draft.title);
    setQuestions(draft.questions);
    setPracticeErrors({});
    setPendingDeleteId(null);
    setCreating(true);
  };

  const handleDeleteChallenge = async (challengeId: string) => {
    if (deletingBusyId) return;
    setDeletingBusyId(challengeId);
    try {
      await deleteChallenge(challengeId);
      if (editingChallengeId === challengeId) resetEditor();
      setPendingDeleteId(null);
      toast({
        title: "Scenario deleted from this device",
        description: "Only your browser's local practice copy was removed.",
      });
    } catch (error) {
      toast({
        title: "Couldn't delete scenario",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDeletingBusyId(null);
    }
  };

  return (
    <div id="daily-challenges-extension-container" className="space-y-4">
      {/* Header Banner */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
            <Flame className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-bold text-foreground tracking-tight">
              Daily Cognitive Scenarios
            </h3>
            <p className="text-xs text-muted-foreground">
              Practice mental models with short, account-local scenarios. Point rewards are paused.
            </p>
          </div>
        </div>
        <Badge variant="secondary" className="bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-semibold px-2.5 py-1 rounded-full border-none">
          Daily Reset
        </Badge>
      </div>

      {!activeChallenge && <div className="space-y-3">
        <Button variant="outline" size="sm" onClick={openCreateEditor}>
          {creating ? "Close creator" : "Create a scenario"}
        </Button>
        {creating && (
          <form
            className="space-y-3 rounded-xl border p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (creatingBusy) return;
              const check = validatePracticeDraft(title, questions);
              setPracticeErrors(check.errors);
              if (!check.ok) {
                toast({
                  title: "Scenario needs a fix",
                  description: firstPracticeError(check.errors),
                  variant: "destructive",
                });
                return;
              }
              setCreatingBusy(true);
              try {
                const now = Date.now();
                if (editingChallengeId) {
                  const existing = challenges.find((item) => item.id === editingChallengeId);
                  await updateChallenge(
                    editingChallengeId,
                    toPracticeChallenge(title, questions, {
                      id: editingChallengeId,
                      now: existing?.createdAt ?? now,
                    }),
                  );
                  resetEditor();
                  toast({
                    title: "Scenario updated on this device",
                    description: "Changes are saved locally on this browser only.",
                  });
                } else {
                  await createChallenge(
                    toPracticeChallenge(title, questions, { id: crypto.randomUUID(), now }),
                  );
                  resetEditor();
                  toast({
                    title: "Scenario saved on this device",
                    description: "This practice scenario is not shared or synced.",
                  });
                }
              } catch (error) {
                toast({
                  title: editingChallengeId ? "Couldn't update scenario" : "Couldn't save scenario",
                  description: error instanceof Error ? error.message : "Please try again.",
                  variant: "destructive",
                });
              } finally {
                setCreatingBusy(false);
              }
            }}
          >
            <p className="text-xs text-muted-foreground">
              {editingChallengeId
                ? "Edit your local practice scenario — updates stay on this browser, reset any previous local score, and earn no XP."
                : `Create a local practice scenario — up to ${PRACTICE_LIMITS.maxQuestions} questions, each with two answers and an optional explanation. It is not shared, not moderated and earns no XP.`}
            </p>

            <div className="space-y-1">
              <Input
                aria-label="Scenario title"
                placeholder="Title"
                maxLength={PRACTICE_LIMITS.title}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                aria-invalid={Boolean(practiceErrors.title)}
              />
              {practiceErrors.title && (
                <p className="text-xs text-destructive">{practiceErrors.title}</p>
              )}
            </div>

            {questions.map((q, index) => (
              <fieldset key={index} className="space-y-2 rounded-lg border border-border/60 p-3">
                <legend className="px-1 text-xs font-medium text-muted-foreground">
                  Question {index + 1}
                </legend>

                <div className="space-y-1">
                  <Input
                    aria-label={`Question ${index + 1}`}
                    placeholder="Question"
                    maxLength={PRACTICE_LIMITS.prompt}
                    value={q.prompt}
                    onChange={(e) =>
                      setQuestions((prev) =>
                        prev.map((item, i) => (i === index ? { ...item, prompt: e.target.value } : item)),
                      )
                    }
                    aria-invalid={Boolean(practiceErrors[`q${index}.prompt`])}
                  />
                  {practiceErrors[`q${index}.prompt`] && (
                    <p className="text-xs text-destructive">{practiceErrors[`q${index}.prompt`]}</p>
                  )}
                </div>

                {(["A", "B"] as const).map((letter, optionIndex) => {
                  const option = q.options[optionIndex];
                  return (
                    <div key={letter} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={`correct-${index}`}
                          aria-label={`Answer ${letter} is correct for question ${index + 1}`}
                          checked={q.correctIndex === optionIndex}
                          onChange={() =>
                            setQuestions((prev) =>
                              prev.map((item, i) =>
                                i === index
                                  ? { ...item, correctIndex: optionIndex === 0 ? 0 : 1 }
                                  : item,
                              ),
                            )
                          }
                        />
                        <Input
                          aria-label={`Answer ${letter} for question ${index + 1}`}
                          placeholder={`Answer ${letter}`}
                          maxLength={PRACTICE_LIMITS.option}
                          value={option.label}
                          onChange={(e) =>
                            setQuestions((prev) =>
                              prev.map((item, i) =>
                                i === index
                                  ? {
                                      ...item,
                                      options: item.options.map((o, oi) =>
                                        oi === optionIndex ? { ...o, label: e.target.value } : o,
                                      ) as PracticeQuestionDraft["options"],
                                    }
                                  : item,
                              ),
                            )
                          }
                          aria-invalid={Boolean(practiceErrors[`q${index}.option${letter}`])}
                        />
                      </div>
                      <Input
                        aria-label={`Explanation for answer ${letter} of question ${index + 1}`}
                        placeholder="Why (optional)"
                        maxLength={PRACTICE_LIMITS.explanation}
                        value={option.explanation}
                        onChange={(e) =>
                          setQuestions((prev) =>
                            prev.map((item, i) =>
                              i === index
                                ? {
                                    ...item,
                                    options: item.options.map((o, oi) =>
                                      oi === optionIndex ? { ...o, explanation: e.target.value } : o,
                                    ) as PracticeQuestionDraft["options"],
                                  }
                                : item,
                            ),
                          )
                        }
                      />
                      {practiceErrors[`q${index}.option${letter}`] && (
                        <p className="text-xs text-destructive">
                          {practiceErrors[`q${index}.option${letter}`]}
                        </p>
                      )}
                    </div>
                  );
                })}

                <p className="text-[11px] text-muted-foreground">
                  Selecting the radio button marks that answer correct.
                </p>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={questions.length === 1}
                  onClick={() =>
                    setQuestions((prev) => prev.filter((_, i) => i !== index))
                  }
                >
                  Remove question
                </Button>
              </fieldset>
            ))}

            {practiceErrors.questions && (
              <p className="text-xs text-destructive">{practiceErrors.questions}</p>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={questions.length >= PRACTICE_LIMITS.maxQuestions}
                onClick={() =>
                  setQuestions((prev) =>
                    prev.length >= PRACTICE_LIMITS.maxQuestions
                      ? prev
                      : [...prev, emptyPracticeQuestion()],
                  )
                }
              >
                Add another question
              </Button>
              <Button type="submit" size="sm" disabled={creatingBusy}>
                {creatingBusy
                  ? "Saving…"
                  : editingChallengeId
                    ? "Save changes"
                    : "Save scenario"}
              </Button>
              {editingChallengeId && (
                <Button type="button" variant="ghost" size="sm" onClick={resetEditor} disabled={creatingBusy}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        )}
      </div>}

      {/* Main Challenge Interface */}
      {!activeChallenge ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {challenges.map((challenge) => {
            const attempt = attempts.find((a) => a.challengeId === challenge.id);
            const isCompleted = !!attempt?.isCompleted;
            const canEditLocal = isEditablePracticeChallenge(challenge);
            const confirmingDelete = pendingDeleteId === challenge.id;

            return (
              <Card
                key={challenge.id}
                id={`challenge-card-${challenge.id}`}
                className="p-4 rounded-2xl border-border/60 bg-card hover:border-amber-500/40 transition-all flex flex-col justify-between gap-3 group"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {challenge.category}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline" className="text-[10px] h-4.5 px-1.5 rounded-full capitalize">
                        {challenge.difficulty}
                      </Badge>
                      <span className="text-xs font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                        <Sparkles className="w-3 h-3" /> Points paused
                      </span>
                    </div>
                  </div>

                  <h4 className="font-bold text-sm sm:text-[15px] text-foreground leading-snug group-hover:text-amber-500 transition-colors">
                    {challenge.title}
                  </h4>
                  <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                    {challenge.description}
                  </p>
                </div>

                <div className="pt-2 border-t border-border/40 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" /> {challenge.scenarios.length} questions
                  </span>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {canEditLocal && !confirmingDelete && (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Edit scenario ${challenge.title}`}
                          className="h-7 px-2 text-xs"
                          onClick={() => openEditEditor(challenge)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Delete scenario ${challenge.title}`}
                          className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                          onClick={() => setPendingDeleteId(challenge.id)}
                        >
                          Delete
                        </Button>
                      </>
                    )}
                    {canEditLocal && confirmingDelete && (
                      <>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          aria-label={`Confirm delete ${challenge.title}`}
                          disabled={deletingBusyId === challenge.id}
                          className="h-7 px-2.5 text-xs"
                          onClick={() => void handleDeleteChallenge(challenge.id)}
                        >
                          {deletingBusyId === challenge.id ? "Deleting…" : "Confirm delete"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={deletingBusyId === challenge.id}
                          className="h-7 px-2 text-xs"
                          onClick={() => setPendingDeleteId(null)}
                        >
                          Cancel
                        </Button>
                      </>
                    )}

                    {isCompleted ? (
                      <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 text-xs font-semibold">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Completed ({attempt.score}%)</span>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => handleStartChallenge(challenge)}
                        className="rounded-full text-xs h-7 px-3.5 bg-amber-500 hover:bg-amber-600 text-white font-semibold gap-1"
                      >
                        <span>Start Challenge</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        /* Active Challenge Runner Mode */
        <Card className="p-5 rounded-2xl border-amber-500/30 bg-card space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-border/40 pb-3">
            <Button
              variant="ghost"
              size="sm"
              className="text-xs h-7 px-2 text-muted-foreground hover:text-foreground gap-1"
              onClick={() => setActiveChallenge(null)}
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </Button>
            <div className="text-xs font-semibold text-muted-foreground">
              Scenario {currentScenarioIndex + 1} of {activeChallenge.scenarios.length}
            </div>
          </div>

          {!showResults ? (
            <div className="space-y-4">
              <div>
                <h4 className="font-bold text-base text-foreground leading-snug">
                  {activeChallenge.scenarios[currentScenarioIndex].prompt}
                </h4>
              </div>

              <div className="space-y-2.5">
                {activeChallenge.scenarios[currentScenarioIndex].options.map((option) => {
                  const isSelected =
                    selectedAnswers[activeChallenge.scenarios[currentScenarioIndex].id] === option.id;

                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() =>
                        handleSelectOption(
                          activeChallenge.scenarios[currentScenarioIndex].id,
                          option.id,
                        )
                      }
                      className={`w-full text-left p-3.5 rounded-xl border text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                        isSelected
                          ? "border-amber-500 bg-amber-500/10 text-foreground ring-1 ring-amber-500"
                          : "border-border/60 bg-muted/20 hover:bg-muted/40 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-border/40 flex justify-end">
                <Button
                  disabled={
                    !selectedAnswers[activeChallenge.scenarios[currentScenarioIndex].id] || isSubmitting
                  }
                  onClick={handleNextOrSubmit}
                  className="rounded-full text-xs font-semibold px-5 h-8 bg-amber-500 hover:bg-amber-600 text-white"
                >
                  {currentScenarioIndex < activeChallenge.scenarios.length - 1
                    ? "Next Question"
                    : isSubmitting
                    ? "Submitting..."
                    : "Complete Scenario"}
                </Button>
              </div>
            </div>
          ) : (
            /* Results Breakdown */
            <div className="text-center py-4 space-y-3">
              {attemptOutcome?.isSuccessful ? (
                <div className="w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center mx-auto">
                  <Award className="w-6 h-6" />
                </div>
              ) : (
                <div className="w-12 h-12 rounded-full bg-amber-500/15 text-amber-500 flex items-center justify-center mx-auto">
                  <HelpCircle className="w-6 h-6" />
                </div>
              )}

              <h4 className="font-bold text-lg text-foreground">
                {attemptOutcome?.isSuccessful ? "Scenario Solved!" : "Nice Effort!"}
              </h4>

              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                You achieved a score of <strong>{attemptOutcome?.score}%</strong>. Points are temporarily paused.
              </p>

              <div className="pt-2">
                <Button
                  onClick={() => setActiveChallenge(null)}
                  className="rounded-full text-xs font-semibold h-8 px-6"
                >
                  Continue Learning
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
