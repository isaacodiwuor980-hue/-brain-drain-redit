import { deleteObject, getDownloadURL, getStorage, ref, uploadBytes } from "firebase/storage";
import type { StoryAttachment } from "./types";
import { firebaseApp, firebaseConfig } from "./firebase-app";

export type ProfileImageKind = "avatar" | "cover";
export const PROFILE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

async function hasMatchingImageSignature(file: File): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (file.type === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (file.type === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (file.type === "image/webp") {
    return bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  }
  return false;
}

/**
 * Upload a profile image to the signed-in user's own storage namespace.
 * The returned download URL is a bearer URL intended for display as a
 * public profile asset; never use this helper for private user documents.
 */
export async function uploadProfileImage(
  userId: string,
  kind: ProfileImageKind,
  file: File,
): Promise<string> {
  if (!userId || userId.length > 128 || !/^[A-Za-z0-9_-]+$/.test(userId)) {
    throw new Error("A valid authenticated user is required.");
  }
  if (kind !== "avatar" && kind !== "cover") throw new Error("Invalid profile image type.");
  if (!(file instanceof Blob) || file.size <= 0 || file.size > PROFILE_IMAGE_MAX_BYTES) {
    throw new Error("Choose an image no larger than 2 MB.");
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error("Only JPEG, PNG or WebP images are supported.");
  }
  if (!(await hasMatchingImageSignature(file))) {
    throw new Error("The image content does not match its declared file type.");
  }
  if (!firebaseConfig.storageBucket) {
    throw new Error("Profile image storage is not configured.");
  }

  const storage = getStorage(firebaseApp);
  const imageRef = ref(storage, `users/${userId}/profile/${kind}`);
  await uploadBytes(imageRef, file, {
    contentType: file.type,
    cacheControl: "public, max-age=3600",
  });
  return getDownloadURL(imageRef);
}


export const STORY_STORAGE_FILE_LIMIT = 1024 * 1024;

async function hasMatchingStorySignature(blob: Blob, contentType: string): Promise<boolean> {
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  if (contentType === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === "image/png") {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (contentType === "image/webp") {
    return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  }
  if (contentType === "image/gif") {
    const signature = String.fromCharCode(...bytes.slice(0, 6));
    return signature === "GIF87a" || signature === "GIF89a";
  }
  if (contentType === "application/pdf") {
    return bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
  }
  return false;
}

/**
 * Upload a small Story attachment into the creator's public Story namespace.
 * Firebase Storage rules verify the authenticated owner and the public-only
 * custom metadata. Existing links, HTML and text are kept as their authored
 * inline values and are not uploaded.
 */
export async function uploadStoryAttachment(
  userId: string,
  storyId: string,
  attachment: StoryAttachment,
  expiresAt: number,
): Promise<StoryAttachment> {
  if (!userId || !/^[A-Za-z0-9_-]{1,128}$/.test(userId) ||
      !storyId || !/^[A-Za-z0-9_-]{1,120}$/.test(storyId) ||
      !attachment.id || !/^[A-Za-z0-9_-]{1,120}$/.test(attachment.id)) {
    throw new Error("Invalid Story media ownership or ID.");
  }
  if (attachment.kind !== "image" && attachment.kind !== "file") return attachment;
  if (!attachment.url.startsWith("data:")) {
    throw new Error("Story image and PDF uploads must originate from the selected local file.");
  }
  if (!firebaseConfig.storageBucket) throw new Error("Story media storage is not configured.");

  const response = await fetch(attachment.url);
  if (!response.ok) throw new Error("Could not read the selected Story attachment.");
  const blob = await response.blob();
  const contentType = attachment.mimeType || blob.type;
  const allowed = attachment.kind === "image"
    ? new Set(["image/jpeg", "image/png", "image/webp", "image/gif"])
    : new Set(["application/pdf"]);
  if (!allowed.has(contentType)) throw new Error("This Story attachment type is not supported.");
  if (blob.size <= 0 || blob.size > STORY_STORAGE_FILE_LIMIT) throw new Error("Story attachments must be 1 MB or smaller.");
  if (!(await hasMatchingStorySignature(blob, contentType))) throw new Error("The attachment content does not match its declared file type.");

  const storage = getStorage(firebaseApp);
  const objectPath = `stories/${userId}/${storyId}/${attachment.id}`;
  const objectRef = ref(storage, objectPath);
  await uploadBytes(objectRef, blob, {
    contentType,
    cacheControl: "public, max-age=86400",
    customMetadata: {
      ownerId: userId,
      storyId,
      visibility: "public",
      expiresAt: String(expiresAt),
    },
  });
  const url = await getDownloadURL(objectRef);
  return { ...attachment, url, mimeType: contentType, sizeBytes: blob.size };
}

/** Remove a newly uploaded object only during a known, non-committed rollback. */
export async function deleteStoryAttachmentUpload(userId: string, storyId: string, attachmentId: string): Promise<void> {
  if (!userId || !/^[A-Za-z0-9_-]{1,128}$/.test(userId) ||
      !storyId || !/^[A-Za-z0-9_-]{1,120}$/.test(storyId) ||
      !attachmentId || !/^[A-Za-z0-9_-]{1,120}$/.test(attachmentId)) {
    throw new Error("Invalid Story media path.");
  }
  await deleteObject(ref(getStorage(firebaseApp), `stories/${userId}/${storyId}/${attachmentId}`));
}
