import { getDownloadURL, getStorage, ref, uploadBytes } from "firebase/storage";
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
