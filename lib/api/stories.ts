import type { Story, StoryAttachment } from "../types";
import { api, ApiError } from "../api-client";
import { hasStoryPayload, STORY_ATTACHMENT_LIMIT } from "../story-attachments";

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const ALLOWED_MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "application/pdf",
]);

export interface SharedStoriesResponse {
  stories: Story[];
  source: "supabase";
}

function authHeaders(token?: string | null): Record<string, string> | undefined {
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function assertStory(value: unknown): asserts value is Story {
  if (!isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.userId !== "string" ||
      typeof value.authorName !== "string" ||
      (value.type !== "note" && value.type !== "media") ||
      typeof value.createdAt !== "number" ||
      !Number.isFinite(value.createdAt) ||
      typeof value.expiresAt !== "number" ||
      !Number.isFinite(value.expiresAt) ||
      typeof value.content !== "string" ||
      (value.attachments !== undefined && !Array.isArray(value.attachments))) {
    throw new Error("Invalid shared Story response");
  }
}

/** A local-only fallback is safe only when the server explicitly says off. */
export function isSharedStoriesFeatureDisabled(error: unknown): boolean {
  return error instanceof ApiError &&
    error.status === 404 &&
    isRecord(error.body) &&
    error.body.code === "FEATURE_DISABLED";
}

/** Decode FileReader's base64 data URL without trusting its declared size. */
export function decodeStoryMediaDataUrl(
  dataUrl: string,
  expectedMimeType?: string,
): { mimeType: string; bytes: Uint8Array } {
  const match = /^data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+);base64,([a-z0-9+/]+={0,2})$/i.exec(dataUrl);
  if (!match) throw new Error("Re-attach this file before publishing a shared Story.");
  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_MEDIA_TYPES.has(mimeType)) throw new Error("This file type is not supported for shared Stories.");
  if (expectedMimeType && expectedMimeType.toLowerCase() !== mimeType) {
    throw new Error("The attachment's file type does not match its content.");
  }

  let binary: string;
  try {
    binary = atob(match[2]);
  } catch {
    throw new Error("The attachment could not be decoded.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_MEDIA_BYTES) {
    throw new Error("Shared Story media must be between 1 byte and 10 MB.");
  }
  return { mimeType, bytes };
}

function assertMediaKind(kind: StoryAttachment["kind"], mimeType: string) {
  if ((kind === "image" && !mimeType.startsWith("image/")) ||
      (kind === "video" && !mimeType.startsWith("video/")) ||
      (kind === "file" && mimeType !== "application/pdf")) {
    throw new Error("The attachment type does not match the selected file.");
  }
}

async function uploadMedia(
  attachment: StoryAttachment,
  token: string,
): Promise<StoryAttachment> {
  if (!attachment.url.startsWith("data:")) {
    throw new Error("Re-attach this media file to upload it to shared Stories.");
  }
  const { mimeType, bytes } = decodeStoryMediaDataUrl(attachment.url, attachment.mimeType);
  assertMediaKind(attachment.kind, mimeType);
  if (attachment.sizeBytes !== undefined && attachment.sizeBytes !== bytes.byteLength) {
    throw new Error("The attachment changed before upload. Please select it again.");
  }

  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const uploaded = await api.request<{
    path: string;
    mimeType: string;
    sizeBytes: number;
  }>("/api/stories/media", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": mimeType,
    },
    body,
    timeoutMs: 30_000,
    retries: 0,
  });

  if (!isRecord(uploaded) ||
      typeof uploaded.path !== "string" ||
      typeof uploaded.mimeType !== "string" ||
      uploaded.mimeType !== mimeType ||
      typeof uploaded.sizeBytes !== "number" ||
      uploaded.sizeBytes !== bytes.byteLength ||
      !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|gif|mp4|webm|pdf)$/i.test(uploaded.path)) {
    throw new Error("The Story media upload could not be verified.");
  }

  return {
    ...attachment,
    url: uploaded.path,
    mimeType,
    sizeBytes: uploaded.sizeBytes,
  };
}

export async function listSharedStories(
  token?: string | null,
  signal?: AbortSignal,
): Promise<Story[]> {
  const response = await api.get<unknown>("/api/stories", {
    cache: "no-store",
    retries: 0,
    timeoutMs: 15_000,
    signal,
    headers: authHeaders(token),
  });
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.stories)) {
    throw new Error("Invalid shared Stories response");
  }
  const stories = response.stories;
  for (const story of stories) assertStory(story);
  return stories.filter((story) => story.expiresAt > Date.now());
}

async function queueUnpublishedStoryMedia(paths: string[], token: string): Promise<void> {
  const unique = [...new Set(paths)];
  if (!unique.length) return;

  try {
    // This route accepts only registered uploads not yet attached to a Story.
    // It queues durable cleanup; Storage deletion is performed by the worker.
    await api.request<unknown>("/api/stories/media", {
      method: "DELETE",
      headers: authHeaders(token),
      body: JSON.stringify({ paths: unique }),
      timeoutMs: 10_000,
      retries: 0,
    });
  } catch {
    // The registry's 24-hour orphan sweep remains the recovery path if this
    // best-effort early cleanup request is unavailable.
  }
}

export async function createSharedStory(
  input: Pick<Story, "id" | "type"> & {
    content?: string;
    attachments?: StoryAttachment[];
    brainId?: string;
  },
  token: string,
): Promise<Story> {
  if (!token) throw new Error("Sign in before publishing a shared Story.");
  const incomingAttachments = input.attachments ?? [];
  if (incomingAttachments.length > STORY_ATTACHMENT_LIMIT) {
    throw new Error(`A Story can contain at most ${STORY_ATTACHMENT_LIMIT} attachments.`);
  }
  if (!hasStoryPayload(input.content ?? "", incomingAttachments)) {
    throw new Error("A Story needs text or at least one attachment.");
  }
  const attachments: StoryAttachment[] = [];
  const uploadedMediaPaths: string[] = [];
  try {
    for (const attachment of incomingAttachments) {
      if (["image", "video", "file"].includes(attachment.kind)) {
        const uploaded = await uploadMedia(attachment, token);
        attachments.push(uploaded);
        uploadedMediaPaths.push(uploaded.url);
      } else {
        attachments.push(attachment);
      }
    }
  } catch (error) {
    // Only these uploads are known to be unpublished: the Story publication
    // request has not started. Never run this cleanup after POST /api/stories,
    // because a lost response may mean the database commit already succeeded.
    await queueUnpublishedStoryMedia(uploadedMediaPaths, token);
    throw error;
  }

  // Never automatically retry this POST. A timeout can occur after the server
  // has inserted the Story; the caller should refresh before attempting again.
  const response = await api.post<unknown>("/api/stories", {
    id: input.id,
    type: input.type,
    content: input.content ?? "",
    attachments,
    ...(input.brainId ? { brainId: input.brainId } : {}),
  }, {
    headers: authHeaders(token),
    timeoutMs: 20_000,
  });

  if (!isRecord(response) || !isRecord(response.story)) {
    throw new Error("The server did not confirm the shared Story.");
  }
  assertStory(response.story);
  return response.story;
}

export async function markSharedStoryViewed(storyId: string, token: string): Promise<void> {
  const response = await api.post<unknown>(
    `/api/stories/${encodeURIComponent(storyId)}/view`,
    {},
    { headers: authHeaders(token), timeoutMs: 10_000 },
  );
  if (!isRecord(response) || response.storyId !== storyId || response.viewed !== true) {
    throw new Error("The Story view could not be confirmed.");
  }
}

export async function deleteSharedStory(storyId: string, token: string): Promise<void> {
  const response = await api.request<unknown>(
    `/api/stories/${encodeURIComponent(storyId)}`,
    { method: "DELETE", headers: authHeaders(token), timeoutMs: 10_000 },
  );
  if (!isRecord(response) || response.deleted !== true) {
    throw new Error("The Story deletion could not be confirmed.");
  }
}
