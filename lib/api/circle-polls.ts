import { api, ApiError } from "../api-client";
import { getVerifiedAuthToken } from "../verified-auth-token";

export interface CirclePoll {
  id: string;
  question: string;
  options: string[];
  myChoice: number | null;
  /** Totals are sent only after the reader has voted. */
  totals: number[] | null;
}

const path = (circleId: string) => `/api/communities/${encodeURIComponent(circleId)}/polls`;
const auth = async (ownerId: string) => ({ Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` });

/** Returns null while the server has polls switched off. */
export async function listCirclePolls(circleId: string, ownerId: string): Promise<CirclePoll[] | null> {
  try {
    const response = await api.request<{ polls?: CirclePoll[] }>(path(circleId), { method: "GET", headers: await auth(ownerId) });
    return response?.polls ?? [];
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function createCirclePoll(circleId: string, ownerId: string, question: string, options: string[]): Promise<void> {
  await api.request(path(circleId), { method: "POST", json: { question, options }, headers: await auth(ownerId) });
}

export async function voteCirclePoll(circleId: string, ownerId: string, pollId: string, option: number): Promise<void> {
  await api.request(`${path(circleId)}/${encodeURIComponent(pollId)}/vote`, { method: "PUT", json: { option }, headers: await auth(ownerId) });
}
