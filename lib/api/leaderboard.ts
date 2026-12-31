import { api } from "../api-client";
import { getVerifiedAuthToken } from "../verified-auth-token";

export type LeaderboardWindow = "daily" | "weekly" | "all_time";
export interface LeaderboardRow {
  ownerId: string;
  score: number;
  rank: number;
  displayName?: string;
}

export async function fetchLeaderboard(window: LeaderboardWindow, ownerId: string): Promise<LeaderboardRow[]> {
  const response = await api.request<{ entries?: LeaderboardRow[] }>(`/api/xp/leaderboard?window=${window}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` },
  });
  return response?.entries ?? [];
}
