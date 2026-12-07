import { api } from "./api-client";
import { getAuthSession } from "./auth-token";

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
 * Upload profile media through the API using the active Supabase Auth session.
 * The API verifies the access token and derives the owner UUID server-side;
 * the client never chooses a Storage path or owner namespace.
 */
export async function uploadProfileImage(kind: ProfileImageKind, file: File): Promise<string> {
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

  const session = await getAuthSession();
  if (!session?.token || !session.uid || session.uid.startsWith("guest-")) {
    throw new Error("Sign in with a permanent account before uploading profile images.");
  }

  const result = await api.request<{ url: string; kind: ProfileImageKind }>(
    `/api/me/profile-image/${kind}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.token}`,
        "Content-Type": file.type,
      },
      body: file,
      timeoutMs: 20_000,
    },
  );

  const latest = await getAuthSession();
  if (!latest?.token || latest.uid !== session.uid) {
    throw new Error("Your account changed during the image upload. The image was not attached to the new account.");
  }
  if (result.kind !== kind || typeof result.url !== "string" || !result.url.startsWith("https://")) {
    throw new Error("Profile image upload could not be confirmed.");
  }
  return result.url;
}
