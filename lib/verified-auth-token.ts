import { getAuthSession } from "./auth-token";

/**
 * Return a Firebase bearer token only when it was captured from the exact
 * account whose private cache/mutation is being addressed.
 */
export async function getVerifiedAuthToken(expectedUid: string | null | undefined): Promise<string> {
  if (!expectedUid) throw new Error("Authentication required.");
  const session = await getAuthSession();
  if (!session?.token || session.uid !== expectedUid) {
    throw new Error("Your sign-in changed. Sign in again.");
  }
  return session.token;
}
