import type { Story } from "../types";
import { api } from "../api-client";

export interface StoriesResponse {
  stories: Story[];
  source: "firebase";
}

export async function listPublicStories(authToken?: string | null): Promise<StoriesResponse> {
  const response = await api.get<StoriesResponse>("/api/stories", {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
    cache: "no-store",
    retries: 0,
  });
  if (!response || !Array.isArray(response.stories) || response.source !== "firebase") {
    throw new Error("Invalid public Stories response");
  }
  return response;
}

export type CreateStoryInput = Pick<Story, "id" | "type" | "content" | "attachments"> & {
  mediaUrl?: string;
  mediaType?: "image" | "video";
};

export async function createStory(
  input: CreateStoryInput,
  authToken: string,
): Promise<{ story: Story }> {
  const response = await api.post<{ story: Story }>("/api/stories", input, {
    headers: { Authorization: `Bearer ${authToken}` },
  });
  if (!response?.story || response.story.id !== input.id || response.story.deliveryState !== "shared") {
    throw new Error("Invalid shared Story response");
  }
  return response;
}
