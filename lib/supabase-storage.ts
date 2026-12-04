import { env } from "./env";
import { getAuthSession } from "./auth-token";

export type ProfileImageKind = "avatar" | "cover";
export const PROFILE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const MIME_EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

async function hasMatchingImageSignature(file: File): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (file.type === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (file.type === "image/png") return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  if (file.type === "image/webp") return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  return false;
}

/** Uploads only to the active Supabase account folder in the public profile-media bucket. */
export async function uploadProfileImage(userId: string, kind: ProfileImageKind, file: File): Promise<string> {
  if (kind !== "avatar" && kind !== "cover") throw new Error("Invalid profile image type.");
  if (!file || file.size <= 0 || file.size > PROFILE_IMAGE_MAX_BYTES) throw new Error("Choose an image no larger than 2 MB.");
  const extension = MIME_EXTENSIONS[file.type];
  if (!extension || !(await hasMatchingImageSignature(file))) throw new Error("Only valid JPEG, PNG or WebP images are supported.");
  if (!env.supabaseUrl || !env.supabasePublishableKey) throw new Error("Supabase Storage is not configured.");
  const session = await getAuthSession();
  if (!session?.token || session.uid !== userId) throw new Error("Your Supabase session changed. Sign in again before uploading.");

  const objectPath = encodeURIComponent(session.uid) + "/" + kind + "." + extension;
  const endpoint = env.supabaseUrl.replace(/\/+$/, "") + "/storage/v1/object/profile-media/" + objectPath;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      apikey: env.supabasePublishableKey,
      Authorization: "Bearer " + session.token,
      "Content-Type": file.type,
      "Cache-Control": "max-age=3600",
      "x-upsert": "true",
    },
    body: file,
  });
  if (!response.ok) {
    throw new Error(response.status === 413 ? "Image is larger than the storage limit." : "Supabase Storage could not save this image.");
  }
  return env.supabaseUrl.replace(/\/+$/, "") + "/storage/v1/object/public/profile-media/" + objectPath;
}