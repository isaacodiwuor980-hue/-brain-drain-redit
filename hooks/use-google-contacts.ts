/**
 * Google Contacts discovery uses a short-lived Google OAuth access token,
 * separately from the user's Supabase Auth session. It never signs out or
 * switches the Brain Drain account. Only the contacts.readonly scope is
 * requested; raw contact emails remain in the browser and only salted hashes
 * are sent to the application API.
 */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { useAuth } from "@/components/auth/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { env } from "@/lib/env";
import { getOrCreateSalt, sha256Hex, type ContactMatch } from "./use-contact-sync";

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken(options?: { prompt?: string }): void;
}
interface GoogleIdentity {
  accounts: {
    oauth2: {
      initTokenClient(options: {
        client_id: string;
        scope: string;
        callback: (response: GoogleTokenResponse) => void;
        error_callback?: (error: { type?: string; message?: string }) => void;
      }): GoogleTokenClient;
    };
  };
}
declare global {
  interface Window { google?: GoogleIdentity; }
}

let googleScriptPromise: Promise<void> | null = null;
function loadGoogleIdentity(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (googleScriptPromise) return googleScriptPromise;
  googleScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-google-identity="true"]');
    const script = existing || document.createElement("script");
    const timeout = window.setTimeout(() => reject(new Error("Google authorization did not load. Check your connection.")), 12_000);
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      if (error) { googleScriptPromise = null; reject(error); }
      else if (window.google?.accounts?.oauth2) resolve();
      else { googleScriptPromise = null; reject(new Error("Google authorization is unavailable in this browser.")); }
    };
    script.addEventListener("load", () => finish(), { once: true });
    script.addEventListener("error", () => finish(new Error("Could not load Google authorization.")), { once: true });
    if (!existing) {
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.dataset.googleIdentity = "true";
      document.head.appendChild(script);
    }
  });
  return googleScriptPromise;
}

async function requestContactsAccessToken(): Promise<string> {
  if (!env.googleOAuthClientId) {
    throw new Error("Google Contacts is not configured yet. Add VITE_GOOGLE_OAUTH_CLIENT_ID to this deployment.");
  }
  await loadGoogleIdentity();
  return new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: env.googleOAuthClientId,
      scope: "https://www.googleapis.com/auth/contacts.readonly",
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(new Error(response.error_description || response.error || "Google did not grant contacts access."));
          return;
        }
        resolve(response.access_token);
      },
      error_callback: (error) => reject(new Error(error.message || "Google authorization was closed or blocked.")),
    });
    client.requestAccessToken({ prompt: "consent" });
  });
}

async function fetchGoogleContactEmailHashes(): Promise<string[]> {
  const accessToken = await requestContactsAccessToken();
  const emails = new Set<string>();
  let pageToken: string | undefined;
  const maxPages = 5;

  for (let page = 0; page < maxPages; page++) {
    const url = new URL("https://people.googleapis.com/v1/people/me/connections");
    url.searchParams.set("personFields", "emailAddresses");
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      if (response.status === 401) throw new Error("Google contacts permission expired. Authorize access again.");
      throw new Error(`Google People API is unavailable (${response.status}).`);
    }
    const data = await response.json() as {
      connections?: Array<{ emailAddresses?: Array<{ value?: string }> }>;
      nextPageToken?: string;
    };
    for (const connection of data.connections ?? []) {
      for (const item of connection.emailAddresses ?? []) {
        if (typeof item.value === "string" && item.value.trim()) emails.add(item.value.trim().toLowerCase());
      }
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }

  if (emails.size === 0) throw new Error("Your Google account has no contacts with email addresses.");
  const salt = getOrCreateSalt();
  const hashes: string[] = [];
  for (const email of emails) hashes.push(await sha256Hex(email + salt));
  return hashes;
}

export function useGoogleContacts() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [matches, setMatches] = useState<ContactMatch[]>([]);
  const [showMatches, setShowMatches] = useState(false);
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = !ownerId || ownerId.startsWith("guest-") || ownerId.startsWith("guest:");

  const findFriendsFromGmail = useMutation({
    mutationFn: async (): Promise<ContactMatch[]> => {
      if (guest) throw new Error("Sign in before finding Gmail friends.");
      if (!ownerId) throw new Error("Sign in before syncing contacts.");
      const hashes = await fetchGoogleContactEmailHashes();
      const token = await getVerifiedAuthToken(ownerId);
      const response = await fetch("/api/discover/by-emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ hashes }),
      });
      if (!response.ok) throw new Error(`Contact matching failed (${response.status}).`);
      const data = await response.json() as { matches?: ContactMatch[] };
      return data.matches ?? [];
    },
    onSuccess: (data) => {
      setMatches(data);
      setShowMatches(true);
      toast({
        title: data.length ? `Found ${data.length} friend${data.length === 1 ? "" : "s"}` : "No friends found yet",
        description: data.length ? "Matches from the Google contacts you approved." : "None of your contacts have joined Brain Drain yet.",
      });
    },
    onError: (error: Error) => toast({ title: "Gmail sync failed", description: error.message, variant: "destructive" }),
  });

  return {
    matches,
    showMatches,
    setShowMatches,
    isLoading: findFriendsFromGmail.isPending,
    findFriendsFromGmail: findFriendsFromGmail.mutate,
    clearMatches: () => { setMatches([]); setShowMatches(false); },
  };
}
