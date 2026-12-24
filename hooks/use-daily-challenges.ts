import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DailyChallenge, UserChallengeAttempt } from "../lib/extension-types";
import { idb } from "../lib/db";
import { formatLocalDate } from "../lib/local-date";
import { useAuth } from "@/components/auth/AuthContext";

const SEED_DAILY_CHALLENGES: DailyChallenge[] = [
  {
    id: "challenge-2026-08-29-react",
    dateString: formatLocalDate(),
    title: "Diagnostic: Memory Leak in Event Bus Graph",
    description: "Identify the critical node where cyclic reference prevents garbage collection in a real-time decision graph.",
    category: "Architecture",
    difficulty: "intermediate",
    type: "diagnostic_tree",
    rewardXp: 150,
    timeLimitSeconds: 180,
    createdAt: Date.now(),
    scenarios: [
      {
        id: "sc-1",
        prompt: "A subscriber registers a listener to a root decision node without an unsubscription hook on teardown. What happens during rapid state switches?",
        options: [
          {
            id: "opt-1a",
            label: "The listener automatically terminates upon garbage collector sweep.",
            explanation: "Incorrect. Strong reference retained by the root event emitter keeps the listener active in memory.",
            isCorrect: false,
          },
          {
            id: "opt-1b",
            label: "The listener retains the enclosing lexical closure, leading to memory accumulation and redundant executions.",
            explanation: "Correct! Closures retained by long-lived emitter instances cause detached DOM/tree memory leaks.",
            isCorrect: true,
          },
          {
            id: "opt-1c",
            label: "The JavaScript runtime promotes the node to WebWorker isolate.",
            explanation: "Incorrect. Runtime does not mutate thread models dynamically.",
            isCorrect: false,
          },
        ],
      },
      {
        id: "sc-2",
        prompt: "How do you enforce deterministic disposal in a graph-based state engine?",
        options: [
          {
            id: "opt-2a",
            label: "Use WeakRef and FinalizationRegistry or explicit AbortController signal propagation across child nodes.",
            explanation: "Correct! Weak references or explicit AbortSignal propagation guarantee lifecycle-bound teardown.",
            isCorrect: true,
          },
          {
            id: "opt-2b",
            label: "Restart the browser tab on every 50th execution.",
            explanation: "Incorrect. Tab reload is not an architectural solution.",
            isCorrect: false,
          },
        ],
      },
    ],
  },
  {
    id: "challenge-2026-08-29-inference",
    dateString: formatLocalDate(),
    title: "Epistemic Tie-Breaking in Conflicting Heuristics",
    description: "Resolve an epistemic divergence where two specialist decision models recommend opposite clinical actions.",
    category: "Philosophy & AI",
    difficulty: "advanced",
    type: "causal_inference",
    rewardXp: 200,
    timeLimitSeconds: 240,
    createdAt: Date.now(),
    scenarios: [
      {
        id: "sc-3",
        prompt: "Model A exhibits 92% historical precision on narrow domain cases, while Model B exhibits 81% precision but higher entropy across edge cases. When inputs cross the domain boundary, which weighting algorithm minimizes Bayesian risk?",
        options: [
          {
            id: "opt-3a",
            label: "Strict majority vote unweighted by epistemic uncertainty.",
            explanation: "Incorrect. Simple majority ignores boundary condition confidence drops.",
            isCorrect: false,
          },
          {
            id: "opt-3b",
            label: "Epistemic uncertainty-weighted ensemble with Out-of-Distribution (OOD) penalty weighting.",
            explanation: "Correct! Scaling weights by inverse variance and OOD detection minimizes catastrophe probability.",
            isCorrect: true,
          },
        ],
      },
    ],
  },
];

export function useDailyChallenges() {
  const queryClient = useQueryClient();
  // Phase 2: real user ID for challenge attempts.
  const { user } = useAuth();
  const currentUserId = user?.uid ?? null;
  const todayString = formatLocalDate();

  const {
    data: challenges = [],
    isLoading: isLoadingChallenges,
  } = useQuery({
    queryKey: ["daily_challenges", currentUserId ?? "signed-out", todayString],
    enabled: Boolean(currentUserId),
    queryFn: async () => {
      if (!currentUserId) return [];
      const stored = await idb.getAllStrict<DailyChallenge>("daily_challenges");
      const visible = stored.filter(
        (challenge) =>
          challenge.localOwnerId === currentUserId &&
          (challenge.dateString === todayString || challenge.category === "Practice"),
      );
      const hasTodaysSeed = visible.some(
        (challenge) => challenge.dateString === todayString && challenge.category !== "Practice",
      );
      if (hasTodaysSeed) return visible;
      const seed = SEED_DAILY_CHALLENGES.map((challenge) => ({
        ...challenge,
        id: crypto.randomUUID(),
        localOwnerId: currentUserId,
        dateString: todayString,
        rewardXp: 0,
      }));
      await idb.putAllStrict("daily_challenges", seed);
      return [...visible, ...seed];
    },
    staleTime: 1000 * 60 * 5,
  });

  const {
    data: attempts = [],
    isLoading: isLoadingAttempts,
  } = useQuery({
    queryKey: ["user_challenge_attempts", currentUserId ?? "signed-out"],
    enabled: Boolean(currentUserId),
    queryFn: async () => {
      if (!currentUserId) return [];
      return (await idb.getAllStrict<UserChallengeAttempt>("user_challenge_attempts"))
        .filter((attempt) => attempt.userId === currentUserId);
    },
  });

  const submitAttemptMutation = useMutation({
    mutationFn: async ({
      challengeId,
      answers,
      timeSpentSeconds,
    }: {
      challengeId: string;
      answers: Record<string, string>;
      timeSpentSeconds: number;
    }) => {
      if (!currentUserId) throw new Error("Sign in or continue as a guest before submitting a challenge.");
      const challenge = challenges.find((c) => c.id === challengeId && c.localOwnerId === currentUserId);
      if (!challenge) throw new Error("Challenge not found for the active account.");

      let correctCount = 0;
      challenge.scenarios.forEach((sc) => {
        const selectedOptId = answers[sc.id];
        const correctOpt = sc.options.find((opt) => opt.isCorrect);
        if (selectedOptId === correctOpt?.id) {
          correctCount++;
        }
      });

      const totalScenarios = challenge.scenarios.length;
      const score = Math.round((correctCount / (totalScenarios || 1)) * 100);
      const isSuccessful = score >= 70;
      const xpEarned = 0; // Points are paused; do not record an unawarded reward.

      const attempt: UserChallengeAttempt = {
        id: `${currentUserId}_${challengeId}`,
        userId: currentUserId,
        challengeId,
        dateString: todayString,
        answers,
        isCompleted: true,
        isSuccessful,
        score,
        timeSpentSeconds,
        xpEarned,
        completedAt: Date.now(),
      };

      await idb.putStrict("user_challenge_attempts", attempt);


      return attempt;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["user_challenge_attempts"] });
      queryClient.invalidateQueries({ queryKey: ["reputationData"] });
    },
  });

  const validatePracticeChallenge = (challenge: DailyChallenge) => {
    if (
      !challenge.title.trim() ||
      challenge.title.length > 160 ||
      challenge.scenarios.length === 0 ||
      challenge.scenarios.length > 30 ||
      challenge.scenarios.some(
        (scenario) =>
          !scenario.prompt.trim() ||
          scenario.prompt.length > 2000 ||
          scenario.options.length < 2 ||
          scenario.options.length > 8 ||
          scenario.options.some((option) => !option.label.trim() || option.label.length > 500) ||
          scenario.options.filter((option) => option.isCorrect).length !== 1,
      )
    ) {
      throw new Error("Add a title, valid question, 2–8 answers and exactly one correct answer.");
    }
  };

  const createChallenge = async (challenge: DailyChallenge) => {
    if (!currentUserId) throw new Error("Sign in or continue as a guest before creating a challenge.");
    validatePracticeChallenge(challenge);
    const ownedChallenge = {
      ...challenge,
      id: crypto.randomUUID(),
      localOwnerId: currentUserId,
      rewardXp: 0,
      createdAt: Date.now(),
    };
    await idb.putStrict("daily_challenges", ownedChallenge);
    await queryClient.invalidateQueries({ queryKey: ["daily_challenges", currentUserId] });
  };

  const updateChallenge = async (challengeId: string, challenge: DailyChallenge) => {
    if (!currentUserId) throw new Error("Sign in or continue as a guest before editing a challenge.");
    validatePracticeChallenge(challenge);
    const existing = await idb.getStrict<DailyChallenge>("daily_challenges", challengeId);
    if (!existing || existing.localOwnerId !== currentUserId || existing.category !== "Practice") {
      throw new Error("Only your saved practice scenarios on this device can be edited.");
    }
    const updatedChallenge: DailyChallenge = {
      ...existing,
      ...challenge,
      id: existing.id,
      localOwnerId: currentUserId,
      dateString: existing.dateString,
      category: "Practice",
      rewardXp: 0,
      createdAt: existing.createdAt,
    };
    await idb.putStrict("daily_challenges", updatedChallenge);
    await idb.deleteStrict("user_challenge_attempts", `${currentUserId}_${challengeId}`);
    await queryClient.invalidateQueries({ queryKey: ["daily_challenges", currentUserId] });
    await queryClient.invalidateQueries({ queryKey: ["user_challenge_attempts", currentUserId] });
  };

  const deleteChallenge = async (challengeId: string) => {
    if (!currentUserId) throw new Error("Sign in or continue as a guest before deleting a challenge.");
    const existing = await idb.getStrict<DailyChallenge>("daily_challenges", challengeId);
    if (!existing || existing.localOwnerId !== currentUserId || existing.category !== "Practice") {
      throw new Error("Only your saved practice scenarios on this device can be deleted.");
    }
    await idb.deleteStrict("daily_challenges", challengeId);
    await idb.deleteStrict("user_challenge_attempts", `${currentUserId}_${challengeId}`);
    await queryClient.invalidateQueries({ queryKey: ["daily_challenges", currentUserId] });
    await queryClient.invalidateQueries({ queryKey: ["user_challenge_attempts", currentUserId] });
  };

  return {
    createChallenge,
    updateChallenge,
    deleteChallenge,
    challenges,
    attempts,
    isLoading: isLoadingChallenges || isLoadingAttempts,
    todayString,
    submitAttempt: submitAttemptMutation.mutateAsync,
    isSubmitting: submitAttemptMutation.isPending,
  };
}
