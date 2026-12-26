import { api } from "../api-client";
import { env } from "../env";
import { getVerifiedAuthToken } from "../verified-auth-token";

/** True only when the server confirmed the report reached the queue. */
export async function sendPostReport(postId: string, ownerId: string | null | undefined): Promise<boolean> {
  if (!env.apiEnabled || !env.features.sharedPosts || !ownerId) return false;
  try {
    const response = await api.request<{ result?: string }>(`/api/posts/${encodeURIComponent(postId)}/report`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` },
    });
    return response?.result === "reported" || response?.result === "already_reported";
  } catch {
    return false;
  }
}
