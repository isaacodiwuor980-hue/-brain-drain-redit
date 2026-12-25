import { api } from "../api-client";
import { env } from "../env";

export interface BlockedAccount {
  userId: string;
  username?: string;
  displayName?: string;
  avatarUrl: string | null;
  blockedAt: string;
}

export interface BlockMutationResult {
  userId: string;
  isBlocked: boolean;
  blockedAt: string | null;
}

export async function listBlockedAccounts(): Promise<BlockedAccount[]> {
  if (!env.apiEnabled) return [];
  const data = await api.get<{ blocks: BlockedAccount[] }>("/api/me/blocks", {
    cache: "no-store",
  });
  return Array.isArray(data?.blocks) ? data.blocks : [];
}

export async function blockAccount(userId: string): Promise<BlockMutationResult> {
  if (!env.apiEnabled) {
    throw new Error("Server account blocking is unavailable offline.");
  }
  return api.post<BlockMutationResult>("/api/me/blocks", { userId });
}

export async function unblockAccount(userId: string): Promise<BlockMutationResult> {
  if (!env.apiEnabled) {
    throw new Error("Server account unblocking is unavailable offline.");
  }
  return api.request<BlockMutationResult>(`/api/me/blocks/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}
