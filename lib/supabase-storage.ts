import { api } from "./api-client";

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
 * The browser sends the verified Firebase ID token and raw image bytes.
 * The API maps that token to a Supabase UUID and chooses the storage path;
 * no client-provided owner ID or storage path is accepted.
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

  const { auth } = await import("./firebase-auth");
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error("Sign in before uploading profile images.");
  const token = await currentUser.getIdToken();

  const result = await api.request<{ url: string; kind: ProfileImageKind }>(
    `/api/me/profile-image/${kind}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": file.type,
      },
      body: file,
      timeoutMs: 20_000,
    },
  );

  if (result.kind !== kind || typeof result.url !== "string" || !result.url.startsWith("https://")) {
    throw new Error("Profile image upload could not be confirmed.");
  }
  return result.url;
}
