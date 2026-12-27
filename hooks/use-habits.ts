/**
 * hooks/use-habits.ts — Habits feature client hook.
 *
 * Manages account-scoped Habit records in IndexedDB. Public discovery uses
 * server-provided published records only; moderation/publication is paused
 * until server-side identity, schema and moderator authorization are verified.
 *
 * Lifecycle (mirrors skills):
 *   1. Author creates a habit locally (IDB) with status='private'
 *   2. Author calls submitForReview(habitId) → status='in_review'
 *   3. Moderator calls approveAndPublish(habitId) → status='published'
 *      AND upserts to Supabase via PUT /api/v1/habits so other users
 *      can find it via /api/v1/habits/search?q=...
 *   4. Other users, when editing their brain, can search public habits
 *      via useHabits().searchPublic(query) and insert a habit reference
 *      into their node via NodeEditor's handleInsertHabit.
 *
 * Backed by the local IndexedDB 'habits' store. Cloud publication remains
 * disabled until the deployed public.habits schema is reconciled.
 */
import { useState, useCallback, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { env } from "@/lib/env";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { formatLocalDate } from "@/lib/local-date";
import { useToast } from "@/hooks/use-toast";
import type { Habit } from "@/lib/types";
import { useAuth } from "../auth/AuthContext";
import { getAuthSession } from "@/lib/auth-token";
import { isGuestUser } from "@/lib/user-data";
import { isSharedHabitsFeatureDisabled, listMySharedHabits, savePrivateHabit, deletePrivateHabit } from "@/lib/api/habits";

const STORE = "habits";

export interface PublicHabitSearchResult {
  id: string;
  new_routine: string;
  anchor_habit: string;
  timing: "before" | "after";
  reward: string;
  topic: string;
  target_streak: number;
  author_name: string;
}

export function useHabits() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const wantsCloud = Boolean(env.apiEnabled && env.features.sharedHabits && ownerId && user && !isGuestUser(user));
  const [cloudDisabledForOwner, setCloudDisabledForOwner] = useState<string | null>(null);
  const cloudMode = wantsCloud && cloudDisabledForOwner !== ownerId;
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const queryKey = ["habits", ownerId ?? "signed-out"];

  const getCloudToken = async () => {
    if (!ownerId || isGuestUser(user)) throw new Error("Sign in with a full account before syncing private habits.");
    const session = await getAuthSession();
    if (!session?.token || session.uid !== ownerId) throw new Error("Your sign-in changed. Sign in again.");
    return session.token;
  };
  const { toast } = useToast();
  const [habitPickerOpen, setHabitPickerOpen] = useState(false);
  const [habitTemplate, setHabitTemplate] = useState<{
    newRoutine: string;
    anchorHabit: string;
    timing: "before" | "after";
    reward: string;
  }>({ newRoutine: "", anchorHabit: "", timing: "after", reward: "" });

  const { data: queryData, isLoading, error: queryError } = useQuery<{
    habits: Habit[];
    syncError: string | null;
    featureDisabled: boolean;
  }>({
    queryKey,
    staleTime: 30_000,
    refetchInterval: (query) => (cloudMode && !query.state.data?.featureDisabled ? 30_000 : false),
    queryFn: async ({ signal }) => {
      if (!ownerId) return { habits: [], syncError: null, featureDisabled: false };
      const all = await idb.getAllStrict<Habit>(STORE);
      const local = all.filter((habit) => habit.authorId === ownerId);
      if (!cloudMode) return { habits: local, syncError: null, featureDisabled: false };

      try {
        const token = await getCloudToken();
        const remote = await listMySharedHabits(token, signal);
        const localById = new Map(local.map((habit) => [habit.id, habit]));
        const remoteById = new Map<string, Habit>(remote.map((habit) => [habit.id, {
          ...habit,
          authorId: ownerId,
          cloudSync: "synced" as const,
        }]));
        for (const syncedHabit of remoteById.values()) {
          const existingLocal = localById.get(syncedHabit.id);
          const mergedHabit: Habit = existingLocal
            ? {
                ...syncedHabit,
                completionLog: existingLocal.completionLog.length >= syncedHabit.completionLog.length
                  ? existingLocal.completionLog
                  : syncedHabit.completionLog,
              }
            : syncedHabit;
          remoteById.set(syncedHabit.id, mergedHabit);
          if (
            !existingLocal ||
            existingLocal.cloudSync !== "synced" ||
            existingLocal.newRoutine !== mergedHabit.newRoutine ||
            existingLocal.anchorHabit !== mergedHabit.anchorHabit ||
            existingLocal.reward !== mergedHabit.reward
          ) {
            await idb.putStrict(STORE, mergedHabit);
          }
        }
        const pending = local.filter((habit) => habit.status === "private" && habit.cloudSync !== "synced");
        let syncError: string | null = null;
        for (const habit of pending) {
          try {
            const saved = await savePrivateHabit(habit, token);
            const savedHabit: Habit = {
              ...saved,
              authorId: ownerId,
              cloudSync: "synced",
            };
            remoteById.set(saved.id, savedHabit);
            await idb.putStrict(STORE, savedHabit);
          } catch (error) {
            syncError = error instanceof Error ? error.message : "Some private habits could not sync.";
          }
        }
        const synced = [...remoteById.values()];
        const syncedIds = new Set(synced.map((habit) => habit.id));
        const localOnly = local.filter((habit) => !syncedIds.has(habit.id)).map((habit) => ({
          ...habit,
          cloudSync: habit.status === "private" ? "pending" as const : habit.cloudSync,
        }));
        return {
          habits: [...synced, ...localOnly].sort((a, b) => b.createdAt - a.createdAt),
          syncError,
          featureDisabled: false,
        };
      } catch (error) {
        if (isSharedHabitsFeatureDisabled(error)) {
          return { habits: local, syncError: null, featureDisabled: true };
        }
        return {
          habits: local,
          syncError: error instanceof Error ? error.message : "Private habit sync is unavailable.",
          featureDisabled: false,
        };
      }
    },
  });
  const habits = useMemo(() => queryData?.habits ?? [], [queryData?.habits]);
  const isCloudSyncEnabled = cloudMode && !queryData?.featureDisabled;
  const habitsError = queryError instanceof Error ? queryError.message : (cloudSyncError ?? queryData?.syncError ?? null);

  /**
   * habitsByTopic: returns habits matching a given topic.
   * Used by NodeEditor to filter the habit picker to relevant habits
   * for the current brain's topic.
   */
  const habitsByTopic = useCallback(
    (topic: string): Habit[] => {
      if (!topic) return habits;
      return habits.filter((h) => h.topic === topic);
    },
    [habits],
  );

  /**
   * Persist a new habit to IDB. Returns the saved habit (with id + createdAt).
   * New habits start with status='private' (local only, not in Supabase).
   */
  const createHabit = useMutation({
    mutationFn: async (input: {
      newRoutine: string;
      anchorHabit: string;
      timing: "before" | "after";
      reward: string;
      topic: string;
      milestoneId?: string;
      missionId?: string;
      targetStreak?: number;
    }): Promise<Habit> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a habit.");
      if (!input.newRoutine.trim() || !input.anchorHabit.trim() || !input.reward.trim()) {
        throw new Error("Fill in all blanks: new routine, anchor habit, and reward.");
      }
      let habit: Habit = {
        id: crypto.randomUUID(),
        newRoutine: input.newRoutine.trim(),
        anchorHabit: input.anchorHabit.trim(),
        timing: input.timing,
        reward: input.reward.trim(),
        topic: input.topic,
        milestoneId: input.milestoneId,
        missionId: input.missionId,
        completionLog: [],
        targetStreak: input.targetStreak ?? 7,
        status: "private",
        authorId: ownerId,
        authorName: user?.displayName || "Anonymous",
        createdAt: Date.now(),
        cloudSync: cloudMode ? "pending" : "local",
      };
      await idb.putStrict(STORE, habit);
      if (cloudMode) {
        try {
          const saved = await savePrivateHabit(habit, await getCloudToken());
          habit = { ...habit, ...saved, authorId: ownerId, cloudSync: "synced" };
          await idb.putStrict(STORE, habit);
          setCloudSyncError(null);
        } catch (error) {
          if (isSharedHabitsFeatureDisabled(error)) setCloudDisabledForOwner(ownerId);
          setCloudSyncError(error instanceof Error ? error.message : "Habit saved locally; cloud sync is pending.");
          habit = { ...habit, cloudSync: "pending" };
          await idb.putStrict(STORE, habit);
        }
      }
      return habit;
    },
    onSuccess: (habit) => {
      void queryClient.invalidateQueries({ queryKey });
      toast({
        title: "Habit created",
        description: habit.cloudSync === "pending"
          ? `"${habit.newRoutine}" was saved on this device. Cloud sync will retry when available.`
          : `"${habit.newRoutine} ${habit.timing} ${habit.anchorHabit}" — target streak ${habit.targetStreak} days. Status: private.`,
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Could not create habit",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  /**
   * Submit a private habit for moderator review.
   * Changes status from 'private' → 'in_review'.
   */
  const submitForReview = useMutation({
    mutationFn: async (habitId: string): Promise<Habit> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before submitting a habit.");
      if (cloudMode) throw new Error("Private habit sync is enabled, but server-side moderation is not available. This habit remains private.");
      const existing = await idb.getStrict<Habit>(STORE, habitId);
      if (!existing || existing.authorId !== ownerId) throw new Error("Habit not found");
      if (existing.status && existing.status !== "private") {
        throw new Error(`Habit is already ${existing.status} — only private habits can be submitted for review.`);
      }
      const updated: Habit = { ...existing, status: "in_review" };
      await idb.putStrict(STORE, updated);
      return updated;
    },
    onSuccess: (habit) => {
      void queryClient.invalidateQueries({ queryKey });
      toast({
        title: "Saved for review",
        description: `"${habit.newRoutine}" is marked for review on this device only. It has not been sent to a moderation team.`,
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Could not submit",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  /**
   * Publishing is paused until moderation permissions and the deployed
   * habits schema are verified by the server. Never change a local record
   * to "published" based on a client-supplied reviewer identity.
   */
  const approveAndPublish = useMutation({
    mutationFn: async (_input: { habitId: string; reviewerId: string }): Promise<Habit> => {
      throw new Error("Habit publishing is temporarily unavailable until server-side moderation is verified.");
    },
    onError: (err: Error) => {
      toast({ title: "Could not publish", description: err.message, variant: "destructive" });
    },
  });

  /**
   * Search public habits from Supabase via the keyword search endpoint.
   * Used by NodeEditor when a user wants to insert a habit reference
   * into their own brain — they can find any published habit by any author.
   */
  const searchPublic = useMutation({
    mutationFn: async (input: { query: string; topic?: string; limit?: number }): Promise<PublicHabitSearchResult[]> => {
      const query = input.query.trim();
      if (!query || query.length > 120) throw new Error("Enter a search term up to 120 characters.");
      const params = new URLSearchParams({ q: query });
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      const response = await fetchWithTimeout(env.apiBaseUrl + "/api/v1/habits/search?" + params.toString());
      if (!response.ok) {
        void response.body?.cancel?.().catch(() => undefined);
        throw new Error("Habit search is temporarily unavailable.");
      }
      const data = await response.json() as { results?: PublicHabitSearchResult[] };
      const results = Array.isArray(data.results) ? data.results : [];
      return input.topic ? results.filter((habit) => habit.topic === input.topic) : results;
    },
  });

  /**
   * Mark a habit as completed for today (idempotent — only adds the
   * date once). The completionLog is an array of YYYY-MM-DD strings.
   * Note: completionLog is local-only (personal streak tracking) —
   * never synced to Supabase.
   */
  const markCompletedToday = useMutation({
    mutationFn: async (habitId: string): Promise<Habit | null> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before updating a habit.");
      const existing = await idb.getStrict<Habit>(STORE, habitId);
      if (!existing || existing.authorId !== ownerId) throw new Error("Habit not found");
      const today = formatLocalDate();
      if (existing.completionLog.includes(today)) {
        return existing;
      }
      let updated: Habit = {
        ...existing,
        completionLog: [...existing.completionLog, today],
        cloudSync: cloudMode && existing.status === "private" ? "pending" : existing.cloudSync,
      };
      await idb.putStrict(STORE, updated);
      if (cloudMode && existing.status === "private") {
        try {
          const saved = await savePrivateHabit(updated, await getCloudToken());
          updated = { ...updated, ...saved, authorId: ownerId, cloudSync: "synced" };
          await idb.putStrict(STORE, updated);
          setCloudSyncError(null);
        } catch (error) {
          if (isSharedHabitsFeatureDisabled(error)) setCloudDisabledForOwner(ownerId);
          setCloudSyncError(error instanceof Error ? error.message : "Streak update saved locally; cloud sync is pending.");
        }
      }
      return updated;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  /** Delete a habit (only the author should call this). */
  const deleteHabit = useMutation({
    mutationFn: async (habitId: string): Promise<void> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before deleting a habit.");
      const existing = await idb.getStrict<Habit>(STORE, habitId);
      if (!existing || existing.authorId !== ownerId) throw new Error("Habit not found");
      if (cloudMode && existing.cloudSync === "synced" && existing.status === "private") {
        await deletePrivateHabit(habitId, await getCloudToken());
      }
      await idb.deleteStrict(STORE, habitId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  /**
   * handleInsertHabit: state-only helper that closes the picker.
   * NodeEditor passes its own insert callback that writes the
   * HabitNote to the active node; this hook just manages picker state.
   */
  const handleInsertHabit = useCallback(() => {
    setHabitPickerOpen(false);
    setHabitTemplate({ newRoutine: "", anchorHabit: "", timing: "after", reward: "" });
  }, []);

  return {
    habits,
    isLoading,
    cloudSyncError: habitsError,
    isCloudSyncEnabled,
    habitsByTopic,
    habitPickerOpen,
    setHabitPickerOpen,
    habitTemplate,
    setHabitTemplate,
    handleInsertHabit,
    createHabit: createHabit.mutateAsync,
    submitForReview: submitForReview.mutateAsync,
    approveAndPublish: approveAndPublish.mutateAsync,
    searchPublic: searchPublic.mutateAsync,
    markCompletedToday: markCompletedToday.mutateAsync,
    deleteHabit: deleteHabit.mutateAsync,
  };
}
