/**
 * Rejects passwords found in public breaches, using the Have I Been Pwned
 * range API. Only the first 5 characters of the SHA-1 hash are sent.
 *
 * This guards the app's own forms. It cannot stop a direct call to Supabase
 * Auth; only Supabase's own leaked-password protection (paid plans) does that.
 */
export const LEAKED_PASSWORD_ORIGIN = "https://api.pwnedpasswords.com";
export const LEAKED_PASSWORD_MESSAGE =
  "That password has appeared in a known data breach. Please choose a different one.";

export async function assertPasswordNotLeaked(password: string, fetcher: typeof fetch = fetch): Promise<void> {
  let body: string;
  let suffix: string;
  try {
    const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(password));
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
    suffix = hash.slice(5);
    const response = await fetcher(`${LEAKED_PASSWORD_ORIGIN}/range/${hash.slice(0, 5)}`, {
      headers: { "Add-Padding": "true" },
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return;
    body = await response.text();
  } catch {
    // An outage of the breach service must not lock people out of signing up.
    return;
  }
  const leaked = body.split("\n").some((line) => {
    const [candidate, count] = line.trim().split(":");
    return candidate === suffix && Number(count) > 0; // padding rows have count 0
  });
  if (leaked) throw new Error(LEAKED_PASSWORD_MESSAGE);
}
