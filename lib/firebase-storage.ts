import { getDownloadURL, getStorage, ref, uploadBytes } from "firebase/storage";
import { firebaseApp, firebaseConfig } from "./firebase-app";

export type ProfileImageKind = "avatar" | "cover";
export const PROFILE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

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
