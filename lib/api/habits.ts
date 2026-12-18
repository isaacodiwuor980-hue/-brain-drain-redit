import type { Habit } from "../types";
import { api, ApiError } from "../api-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function auth(token: string) {
  if (!token.trim()) throw new Error("Sign in before syncing private habits.");
  return { Authorization: `Bearer ${token}` };
}
function assertHabit(value: unknown): asserts value is Habit {
  if (!isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.newRoutine !== "string" ||
      typeof value.anchorHabit !== "string" ||
      (value.timing !== "before" && value.timing !== "after") ||
      typeof value.reward !== "string" ||
      typeof value.topic !== "string" ||
      !Array.isArray(value.completionLog) ||
      value.completionLog.some((entry) => typeof entry !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry)) ||
      typeof value.targetStreak !== "number" ||
      !["private", "in_review", "published"].includes(String(value.status)) ||
      typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) {
    throw new Error("Invalid private habit response.");
  }
}
export function isSharedHabitsFeatureDisabled(error: unknown): boolean {
  return error instanceof ApiError &&
    error.status === 404 &&
    isRecord(error.body) &&
    error.body.code === "FEATURE_DISABLED";
}

export async function listMySharedHabits(token: string, signal?: AbortSignal): Promise<Habit[]> {
  const response = await api.get<unknown>("/api/v1/habits/mine", {
    cache: "no-store", retries: 0, signal, headers: auth(token),
  });
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.habits)) {
    throw new Error("Invalid private habit catalogue response.");
  }
  response.habits.forEach(assertHabit);
  return response.habits;
}

export async function savePrivateHabit(habit: Habit, token: string): Promise<Habit> {
  const response = await api.request<unknown>("/api/v1/habits", {
    method: "PUT",
    headers: auth(token),
    timeoutMs: 15_000,
    json: {
      id: habit.id,
      newRoutine: habit.newRoutine,
      anchorHabit: habit.anchorHabit,
      timing: habit.timing,
      reward: habit.reward,
      topic: habit.topic,
      milestoneId: habit.milestoneId ?? null,
      missionId: habit.missionId ?? null,
      completionLog: habit.completionLog,
      targetStreak: habit.targetStreak,
    },
  });
  if (!isRecord(response) || response.source !== "supabase") throw new Error("Private habit sync was not confirmed.");
  assertHabit(response.habit);
  return response.habit;
}

export async function deletePrivateHabit(habitId: string, token: string): Promise<void> {
  await api.request<void>(`/api/v1/habits/${encodeURIComponent(habitId)}`, {
    method: "DELETE",
    headers: auth(token),
    timeoutMs: 10_000,
  });
}
