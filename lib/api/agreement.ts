import { api } from "../api-client";

export type AgreementDirection = "agree" | "disagree";
export type AgreementTier = "mouth" | "lunch" | "house" | "life";
export interface AgreementChoice {
  direction: AgreementDirection;
  tier: AgreementTier;
}
export interface MyAgreement extends AgreementChoice {
  weight: 1 | 2 | 3 | 4;
  createdAt: number;
}
export type AgreementTarget =
  | { type: "post"; postId: string }
  | { type: "comment"; postId: string; commentId: string };

function targetPath(target: AgreementTarget): string {
  const postId = encodeURIComponent(target.postId);
  return target.type === "post"
    ? `/api/posts/${postId}/agreement`
    : `/api/posts/${postId}/comments/${encodeURIComponent(target.commentId)}/agreement`;
}

export async function getMyAgreement(
  target: AgreementTarget,
  token: string,
): Promise<MyAgreement | null> {
  const response = await api.get<{ reaction: MyAgreement | null }>(targetPath(target), {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    retries: 0,
  });
  if (!response || !(response.reaction === null || (
    typeof response.reaction === "object" &&
    ["agree", "disagree"].includes(response.reaction.direction) &&
    ["mouth", "lunch", "house", "life"].includes(response.reaction.tier)
  ))) {
    throw new Error("Invalid own agreement response");
  }
  return response.reaction;
}

export async function setMyAgreement(
  target: AgreementTarget,
  choice: AgreementChoice,
  token: string,
): Promise<MyAgreement> {
  const response = await api.post<{ reaction: MyAgreement }>(
    targetPath(target),
    choice,
    { headers: { Authorization: `Bearer ${token}` }, retries: 0 },
  );
  if (!response?.reaction || response.reaction.direction !== choice.direction || response.reaction.tier !== choice.tier) {
    throw new Error("Invalid agreement response");
  }
  return response.reaction;
}

export async function removeMyAgreement(
  target: AgreementTarget,
  token: string,
): Promise<boolean> {
  const response = await api.request<{ removed: boolean }>(
    targetPath(target),
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      retries: 0,
    },
  );
  if (!response || typeof response.removed !== "boolean") throw new Error("Invalid agreement removal response");
  return response.removed;
}
