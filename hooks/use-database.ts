import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext";
import { isVisibleLocalBrain } from "@/lib/local-brain-visibility";
import { isOwnedLocalBrain } from "@/lib/local-record-policy";
import { idb } from "@/lib/db";
import { Brain, Node, BrainData } from "@/lib/types";
import { env } from "@/lib/env";
import { listBrains, isBrainsError, type ListBrainsResponse } from "@/lib/api/brains";
import { isOwnedCloudBrain, isPublicCloudBrain } from "@/lib/cloud-brain-policy";
import { markFirstBrainCreated } from "@/lib/onboarding-metrics";
import { saveBrainGuarded, saveBrainGuardedBatch } from "@/lib/brain-freeze";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { mergeCloudWithLocal } from "@/lib/brain-merge";
import { loadBrainData } from "@/lib/load-brain-data";
import { deleteBrainData } from "@/lib/delete-brain";
import { useToast } from "@/hooks/use-toast";
import { collectLocalBrainExport } from "@/lib/brain-local-export";

const generateId = () => crypto.randomUUID();

// Module-level guard so concurrent `useDatabase` mounts in the same JS
// context don't both try to seed IDB at once.
const seedInProgress = new Set<string>();

function assertVerifiedCloudList(response: ListBrainsResponse, ownerId: string, mine: boolean): void {
  if (!response || !Array.isArray(response.brains) || typeof response.hasMore !== "boolean") {
    throw new Error("The cloud Brain list is malformed.");
  }
  if (response.source !== "supabase" && response.brains.length > 0) {
    throw new Error("Cloud data without a verified server projection cannot be treated as authoritative.");
  }
  const ids = new Set<string>();
  for (const brain of response.brains) {
    if (!brain || typeof brain.id !== "string" || !brain.id || typeof brain.title !== "string" ||
        typeof brain.isPublic !== "boolean" || ids.has(brain.id)) {
      throw new Error("The cloud Brain list is malformed or contains duplicates.");
    }
    ids.add(brain.id);
    if (mine ? !isOwnedCloudBrain(brain, ownerId) : !isPublicCloudBrain(brain)) {
      throw new Error("The cloud Brain list contains a row outside the requested visibility.");
    }
  }
}

export function useDatabase() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = ["brains", ownerId ?? "signed-out"];

  const { data: brains = [], isLoading } = useQuery<Brain[]>({
    queryKey,
    // Do not reuse another account's previous result while an owner-specific
    // Brain query is loading after sign-out/sign-in.
    staleTime: 60_000,
    queryFn: async () => {
      if (!ownerId) return [];
      const stored = await idb.getAllStrict<Brain & { __cloudMetadataOnly?: boolean }>("brains");
      const localBrains = stored.filter((brain) => isOwnedLocalBrain(brain, ownerId) && isVisibleLocalBrain(brain));

      if (import.meta.env.DEV && localBrains.length === 0 && !seedInProgress.has(ownerId)) {
        seedInProgress.add(ownerId);
        try {
          const recheck = await idb.getAllStrict<Brain & { __cloudMetadataOnly?: boolean }>("brains");
          if (!recheck.some((brain) => brain.localOwnerId === ownerId && !brain.__cloudMetadataOnly && isVisibleLocalBrain(brain))) {
            await seedDatabase(ownerId);
          }
        } finally {
          seedInProgress.delete(ownerId);
        }
      }
      const ownedLocalBrains = (await idb.getAllStrict<Brain & { __cloudMetadataOnly?: boolean }>("brains"))
        .filter((brain) => isOwnedLocalBrain(brain, ownerId) && isVisibleLocalBrain(brain));

      if (!env.apiEnabled) return ownedLocalBrains;

      try {
        const guest = !user || ownerId.startsWith("guest-") || ownerId.startsWith("guest:");
        const token = guest ? null : await getVerifiedAuthToken(ownerId);
        const response = await listBrains({ mine: Boolean(token), limit: 100, authToken: token });
        assertVerifiedCloudList(response, ownerId, Boolean(token));
        // Keep cloud results in the query cache only. Persisting a cloud
        // stub without a verified device owner would make it look locally owned.
        // Only server-filtered results and locally owned records are merged.
        return mergeCloudWithLocal(response.brains, ownedLocalBrains);
      } catch (error) {
        if (isBrainsError(error, 401)) {
          try {
            const response = await listBrains({ mine: false, limit: 100 });
            assertVerifiedCloudList(response, ownerId, false);
            return mergeCloudWithLocal(response.brains, ownedLocalBrains);
          } catch {
            return ownedLocalBrains;
          }
        }
        return ownedLocalBrains;
      }
    },
  });
  const getBrainData = (brainId: string) => {
    if (!ownerId) return Promise.reject(new Error("Sign in or continue as a guest before opening a brain."));
    return loadBrainData(brainId, ownerId);
  };

  const saveBrainDataMutation = useMutation({
    mutationFn: async (data: BrainData) => {
      // Local-first data must be committed together; cache-style no-op writes
      // would otherwise report success even when IndexedDB is unavailable.
      if (!ownerId) throw new Error("Sign in or continue as a guest before saving a brain.");
      // Release Immutability + fingerprint transitions live in the single
      // write gate (lib/brain-freeze.ts) — shared with Drawer settings saves.
      const isNewBrain = !brains.some((b) => b.id === data.brain.id);
      await saveBrainGuarded({ ...data.brain, localOwnerId: ownerId }, data.nodes, ownerId);
      // E6: local-only value-moment measurement (once-only, never sent).
      if (isNewBrain) markFirstBrainCreated();
      toast({ title: "Saved on this device", description: "This brain is private to the active account on this browser. Cloud saving and backup are paused." });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const saveBrainDataBatchMutation = useMutation({
    mutationFn: async (data: BrainData[]) => {
      if (data.length === 0) return;
      if (!ownerId) throw new Error("Sign in or continue as a guest before importing brains.");
      const hasNewBrain = data.some((item) => !brains.some((brain) => brain.id === item.brain.id));
      await saveBrainGuardedBatch(data, ownerId);
      if (hasNewBrain) markFirstBrainCreated();
      toast({
        title: "Saved on this device",
        description: "These brains are private to the active account on this browser. Cloud saving and backup are paused.",
      });
    },
    onSuccess: (_result, data) => {
      if (data.length > 0) void queryClient.invalidateQueries({ queryKey });
    },
  });

  const deleteBrainMutation = useMutation({
    mutationFn: async (brainId: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before deleting a brain.");
      return deleteBrainData(brainId, ownerId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const exportData = async () => {
    if (!ownerId) throw new Error("Sign in or continue as a guest before exporting local brains.");
    const exportObj = await collectLocalBrainExport(undefined, ownerId);
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `brain-builder-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Cloud rows remain available only to read-only consumers. Editable
  // workspace views use this strict projection, which also drops malformed,
  // foreign, unowned and cloud-metadata records.
  const localBrains = brains.filter((brain) => isOwnedLocalBrain(brain, ownerId));

  return {
    brains,
    localBrains,
    isLoading,
    getBrainData,
    saveBrainData: saveBrainDataMutation.mutateAsync,
    saveBrainDataBatch: saveBrainDataBatchMutation.mutateAsync,
    deleteBrain: deleteBrainMutation.mutateAsync,
    exportData,
    refresh: () => queryClient.invalidateQueries({ queryKey }),
  };
}

async function seedDatabase(ownerId: string) {
  const b1Id = generateId();
  const b1n1Id = generateId();
  const b1n2Id = generateId();
  const b1n3Id = generateId();
  const b1n4Id = generateId();
  const b1n5Id = generateId();

  const brain1: Brain = {
    id: b1Id,
    isDevelopmentSample: true,
    localOwnerId: ownerId,
    title: "Solar Panel Installation Expert",
    category: "Renewable Energy, China Solars, Large Scale",
    description: "Binary diagnostic for mounting, tilt, and wind load decisions for professional installers.",
    created_at: Date.now(),
    root_node_id: b1n1Id,
  };

  const brain1Nodes: Node[] = [
    { id: b1n1Id, brain_id: b1Id, node_type: "question", question_text: "Is the roof angle greater than 30 degrees?", if_true_node_id: b1n2Id, if_false_node_id: b1n3Id },
    { id: b1n2Id, brain_id: b1Id, node_type: "outcome", result_text: "Use Fixed Tilt Brackets", next_steps: "Use 15° fixed tilt, check rail span <=1.8m, torque to 12Nm." },
    { id: b1n3Id, brain_id: b1Id, node_type: "question", question_text: "Is design wind load > 120 km/h?", if_true_node_id: b1n4Id, if_false_node_id: b1n5Id },
    { id: b1n4Id, brain_id: b1Id, node_type: "outcome", result_text: "Use Reinforced Racking + Ballast", next_steps: "Add mid-clamps every 400mm, ballast >=80kg/m², verify uplift." },
    { id: b1n5Id, brain_id: b1Id, node_type: "outcome", result_text: "Standard Flush Mount", next_steps: "Portrait layout, 2 rails, L-feet at 1.2m spacing." },
  ];

  const b2Id = generateId();
  const b2n1Id = generateId();
  const b2n2Id = generateId();
  const b2n3Id = generateId();
  const b2n4Id = generateId();
  const b2n5Id = generateId();

  const brain2: Brain = {
    id: b2Id,
    isDevelopmentSample: true,
    localOwnerId: ownerId,
    title: "Medical Triage - Fever Pathway",
    category: "Medical, Primary Care",
    description: "Simple yes/no triage for adult fever to guide next steps (educational only).",
    created_at: Date.now() - 100000,
    root_node_id: b2n1Id,
  };

  const brain2Nodes: Node[] = [
    { id: b2n1Id, brain_id: b2Id, node_type: "question", question_text: "Is temperature >= 39.5°C or lasting >3 days?", if_true_node_id: b2n2Id, if_false_node_id: b2n3Id },
    { id: b2n2Id, brain_id: b2Id, node_type: "outcome", result_text: "Seek urgent care", next_steps: "Hydrate, avoid NSAIDs if contraindicated, monitor red flags." },
    { id: b2n3Id, brain_id: b2Id, node_type: "question", question_text: "Any difficulty breathing or chest pain?", if_true_node_id: b2n4Id, if_false_node_id: b2n5Id },
    { id: b2n4Id, brain_id: b2Id, node_type: "outcome", result_text: "Call emergency services", next_steps: "" },
    { id: b2n5Id, brain_id: b2Id, node_type: "outcome", result_text: "Home care", next_steps: "Rest, fluids, paracetamol as directed, recheck in 24h." },
  ];

  await idb.putAllStrict("brains", [brain1, brain2]);
  const ownedNodes = [...brain1Nodes, ...brain2Nodes].map((node) => ({
    ...node,
    isDevelopmentSample: true,
    localOwnerId: ownerId,
  }));
  await idb.putAllStrict("nodes", ownedNodes);
}
