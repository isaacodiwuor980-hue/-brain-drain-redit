/** Conservative client-side size cap for local and shared Story attachments. */
export const STORY_FILE_LIMIT = 1024 * 1024;
export const STORY_VIDEO_LIMIT = 10 * 1024 * 1024;
export const STORY_TEXT_LIMIT = 10_000;
export const STORY_ATTACHMENT_LIMIT = 10;
export function safeStoryLink(input: string): string | null {
  try {
    const url = new URL(input.trim());
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
export function storyFileKind(file: Pick<File, "name" | "type" | "size">): "image" | "video" | "file" | "html" {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new Error("Choose a non-empty attachment.");
  }
  if (["video/mp4", "video/webm"].includes(file.type)) {
    if (file.size > STORY_VIDEO_LIMIT) throw new Error("Choose a video up to 10 MB.");
    return "video";
  }
  if (file.size > STORY_FILE_LIMIT) throw new Error("Choose a JPG, PNG, PDF or HTML file up to 1 MB.");
  if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) return "image";
  if (file.type === "application/pdf" || (file.type === "" && /\.pdf$/i.test(file.name))) return "file";
  if (file.type === "text/html" || (file.type === "" && /\.html?$/i.test(file.name))) return "html";
  throw new Error("Choose a JPG, PNG, GIF, WebP, MP4, WebM, PDF or HTML file.");
}


/** A Story may contain text, one or more attachments, or both. */
export function hasStoryPayload(
  content: string,
  attachments: readonly { kind: string }[],
): boolean {
  return content.trim().length > 0 || attachments.length > 0;
}

/** Classify any uploaded image, video or document attachment as media. */
export function storyPublicationType(
  attachments: readonly { kind: string }[],
): "note" | "media" {
  return attachments.some((attachment) =>
    attachment.kind === "image" ||
    attachment.kind === "video" ||
    attachment.kind === "file",
  ) ? "media" : "note";
}


/** Avoid starting another upload after the shared Story attachment limit. */
export function canAddStoryAttachment(attachments: readonly unknown[]): boolean {
  return attachments.length < STORY_ATTACHMENT_LIMIT;
}
