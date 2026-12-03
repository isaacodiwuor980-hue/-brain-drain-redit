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
import { useState, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { env } from "@/lib/env";
import { useToast } from "@/hooks/use-toast";
import type { Habit } from "@/lib/types";
import { useAuth } from "@/components/auth/AuthContext";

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
  const queryKey = ["habits", ownerId ?? "signed-out"];
  const { toast } = useToast();
  const [habitPickerOpen, setHabitPickerOpen] = useState(false);
  const [habitTemplate, setHabitTemplate] = useState<{
    newRoutine: string;
    anchorHabit: string;
    timing: "before" | "after";
    reward: string;
  }>({ newRoutine: "", anchorHabit: "", timing: "after", reward: "" });

  const { data: habits = [], isLoading } = useQuery<Habit[]>({
    queryKey,
    staleTime: 30_000,
    queryFn: async () => {
      if (!ownerId) return [];
      const all = await idb.getAllStrict<Habit>(STORE);
      // Legacy records without a verified owner are retained on disk but
      // withheld from the active account until an explicit recovery flow.
      return all.filter((habit) => habit.authorId === ownerId);
    },
  });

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
      const habit: Habit = {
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
      };
      await idb.putStrict(STORE, habit);
      return habit;
    },
    onSuccess: (habit) => {
      void queryClient.invalidateQueries({ queryKey });
      toast({
        title: "Habit created",
        description: `"${habit.newRoutine} ${habit.timing} ${habit.anchorHabit}" — target streak ${habit.targetStreak} days. Status: private.`,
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
      const response = await fetch(env.apiBaseUrl + "/api/v1/habits/search?" + params.toString());
      if (!response.ok) throw new Error("Habit search is temporarily unavailable.");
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
      const today = new Date().toISOString().slice(0, 10);
      if (existing.completionLog.includes(today)) {
        return existing;
      }
      const updated: Habit = {
        ...existing,
        completionLog: [...existing.completionLog, today],
      };
      await idb.putStrict(STORE, updated);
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
