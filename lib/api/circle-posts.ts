import { api } from "../api-client";
import { env } from "../env";
import type { Post } from "../types";
import { getVerifiedAuthToken } from "../verified-auth-token";

export function sharedCirclePostsEnabled(): boolean {
  return env.apiEnabled && env.features.sharedPosts && env.features.sharedCommunities;
}

/** Other members' posts in a Circle, as far as the server lets this account read them. */
export async function fetchCirclePosts(circleId: string, ownerId: string): Promise<Post[]> {
  const response = await api.request<{ posts?: Post[] }>(
    `/api/communities/${encodeURIComponent(circleId)}/posts`,
    { method: "GET", headers: { Authorization: `Bearer ${await getVerifiedAuthToken(ownerId)}` } },
  );
  return (response?.posts ?? []).map((post) => ({
    ...post,
    communityId: circleId,
    audience: "circle",
    postType: post.postType === "question" || post.postType === "answer" ? post.postType : "post",
    localOnly: false,
  }));
}
