/**
 * use-google-contacts.ts — Phase 7 (Google Email OAuth)
 *
 * Requests the Google contacts.readonly scope, fetches contacts via the
 * People API, hashes each email with the user's salt, matches against
 * profiles.email_hash. Raw emails never leave the client.
 */

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { getAuthToken } from "@/lib/auth-token";
import { useAuth } from "@/components/auth/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { getOrCreateSalt, sha256Hex, type ContactMatch } from "./use-contact-sync";

async function fetchGoogleContactEmailHashes(): Promise<string[]> {
  // Contact discovery is temporarily gated until a Supabase-native Google
  // identity-linking flow can request contacts.readonly without switching the
  // active account or creating a second application identity.
  throw new Error("Google Contacts permission is not connected to your Supabase account yet. Contact discovery will return when secure account linking is available.");
}
export function useGoogleContacts() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [matches, setMatches] = useState<ContactMatch[]>([]);
  const [showMatches, setShowMatches] = useState(false);
  const guest = !user || user.id.startsWith("guest-");

  const findFriendsFromGmail = useMutation({
    mutationFn: async (): Promise<ContactMatch[]> => {
      if (guest) throw new Error("Sign in with Google first to find Gmail friends");
      const hashes = await fetchGoogleContactEmailHashes();
      const token = await getAuthToken();
      if (!token) throw new Error("Not authenticated");
      const res = await fetch("/api/discover/by-emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ hashes }),
      });
      if (!res.ok) throw new Error(`Server error (status ${res.status})`);
      const data = await res.json();
      return data.matches ?? [];
    },
    onSuccess: (data) => {
      setMatches(data);
      setShowMatches(true);
      if (data.length === 0) {
        toast({
          title: "No friends found yet",
          description: "None of your Gmail contacts have joined Brain Drain yet.",
        });
      } else {
        toast({
          title: `Found ${data.length} friend${data.length === 1 ? "" : "s"}`,
          description: "From your Google contacts.",
        });
      }
    },
    onError: (error: Error) => {
      toast({ title: "Gmail sync failed", description: error.message, variant: "destructive" });
    },
  });

  return {
    matches,
    showMatches,
    setShowMatches,
    isLoading: findFriendsFromGmail.isPending,
    findFriendsFromGmail: findFriendsFromGmail.mutate,
    clearMatches: () => {
      setMatches([]);
      setShowMatches(false);
    },
  };
}
