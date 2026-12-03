import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Pathway, PathwayMilestone, Post } from "../lib/types";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import { useAuth } from "@/components/auth/AuthContext";

type NewPathway = Pick<Pathway, "title" | "description" | "category" | "brainIds">;

export function usePathways() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = ["pathways", ownerId ?? "signed-out"];

  const { data: pathways = [], isLoading } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return [];
      const records = await idb.getAllStrict<Pathway>("pathways");
      // Pathways are private local records until a shared API exists. Legacy
      // records without a trusted owner stay on disk for a recovery flow.
      return records.filter((pathway) => pathway.authorId === ownerId);
    },
    enabled: Boolean(ownerId),
  });

  const createPathwayMutation = useMutation({
    mutationFn: async (data: NewPathway): Promise<Pathway> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a pathway.");
      const title = data.title.trim();
      const description = data.description.trim();
      const category = data.category.trim();
      if (!title || title.length > 120) throw new Error("Enter a pathway title up to 120 characters.");
      if (description.length > 2000 || category.length > 80) throw new Error("Pathway details are too long.");
      if (!Array.isArray(data.brainIds) || data.brainIds.length > 100 ||
          data.brainIds.some((id) => typeof id !== "string" || !id.trim())) {
        throw new Error("Pathway brain references are invalid.");
      }
      const pathway: Pathway = {
        id: crypto.randomUUID(),
        title,
        description,
        category,
        brainIds: [...new Set(data.brainIds)],
        authorId: ownerId,
        forkCount: 0,
        createdAt: Date.now(),
      };
      await idb.putStrict("pathways", pathway);
      return pathway;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const forkPathwayMutation = useMutation({
    mutationFn: async ({ id, newTitle, newDesc }: { id: string; newTitle: string; newDesc: string }): Promise<Pathway> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before forking a pathway.");
      const original = await idb.getStrict<Pathway>("pathways", id);
      if (!original || original.authorId !== ownerId) throw new Error("Pathway not found for the active account.");
      const title = newTitle.trim();
      const description = newDesc.trim();
      if (!title || title.length > 120 || description.length > 2000) {
        throw new Error("Enter a valid fork title and description.");
      }
      const forkedPathway: Pathway = {
        ...original,
        id: crypto.randomUUID(),
        authorId: ownerId,
        title,
        description,
        brainIds: [...original.brainIds],
        milestones: original.milestones?.map((milestone) => ({ ...milestone })),
        forkedFromId: original.id,
        forkCount: 0,
        createdAt: Date.now(),
      };
      const updatedOriginal: Pathway = { ...original, forkCount: original.forkCount + 1 };
      await idb.putStrict("pathways", updatedOriginal);
      await idb.putStrict("pathways", forkedPathway);
      return forkedPathway;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  // Every milestone operation re-reads and verifies the persisted owner.
  // Query-cache membership is not an authorization boundary.
  const updatePathwayMilestones = async (
    pathwayId: string,
    transform: (milestones: PathwayMilestone[]) => PathwayMilestone[],
  ): Promise<Pathway> => {
    if (!ownerId) throw new Error("Sign in or continue as a guest before editing a pathway.");
    const pathway = await idb.getStrict<Pathway>("pathways", pathwayId);
    if (!pathway || pathway.authorId !== ownerId) throw new Error("Pathway not found for the active account.");
    const updated: Pathway = { ...pathway, milestones: transform(pathway.milestones ?? []) };
    await idb.putStrict("pathways", updated);
    return updated;
  };

  const addMilestoneMutation = useMutation({
    mutationFn: async ({ pathwayId, title }: { pathwayId: string; title: string }) => {
      const cleanTitle = title.trim();
      if (!cleanTitle || cleanTitle.length > 160) throw new Error("Enter a milestone title up to 160 characters.");
      const now = Date.now();
      return updatePathwayMilestones(pathwayId, (milestones) => {
        const nextOrder = milestones.length > 0 ? Math.max(...milestones.map((m) => m.order)) + 1 : 0;
        const newMilestone: PathwayMilestone = {
          id: crypto.randomUUID(), title: cleanTitle, order: nextOrder,
          completed: false, createdAt: now, updatedAt: now,
        };
        return [...milestones, newMilestone];
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const renameMilestoneMutation = useMutation({
    mutationFn: async ({ pathwayId, milestoneId, title }: { pathwayId: string; milestoneId: string; title: string }) => {
      const cleanTitle = title.trim();
      if (!cleanTitle || cleanTitle.length > 160) throw new Error("Enter a milestone title up to 160 characters.");
      return updatePathwayMilestones(pathwayId, (milestones) => {
        if (!milestones.some((milestone) => milestone.id === milestoneId)) throw new Error("Milestone not found.");
        return milestones.map((milestone) => milestone.id === milestoneId
          ? { ...milestone, title: cleanTitle, updatedAt: Date.now() } : milestone);
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const attachBrainToMilestoneMutation = useMutation({
    mutationFn: async ({ pathwayId, milestoneId, brainId }: { pathwayId: string; milestoneId: string; brainId: string | undefined }) => {
      return updatePathwayMilestones(pathwayId, (milestones) => {
        if (!milestones.some((milestone) => milestone.id === milestoneId)) throw new Error("Milestone not found.");
        return milestones.map((milestone) => milestone.id === milestoneId
          ? { ...milestone, linkedBrainId: brainId, updatedAt: Date.now() } : milestone);
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const setCognitiveScenarioMutation = useMutation({
    mutationFn: async ({ pathwayId, milestoneId, scenario }: { pathwayId: string; milestoneId: string; scenario: string }) => {
      const cleanScenario = scenario.trim();
      if (cleanScenario.length > 500) throw new Error("A cognitive scenario must be 500 characters or fewer.");
      return updatePathwayMilestones(pathwayId, (milestones) => {
        if (!milestones.some((milestone) => milestone.id === milestoneId)) throw new Error("Milestone not found.");
        return milestones.map((milestone) => milestone.id === milestoneId
          ? { ...milestone, cognitiveScenario: cleanScenario, updatedAt: Date.now() } : milestone);
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const completeMilestoneMutation = useMutation({
    mutationFn: async ({ pathwayId, milestoneId, completionNotes }: { pathwayId: string; milestoneId: string; completionNotes?: string }) => {
      if ((completionNotes?.length ?? 0) > 2000) throw new Error("Completion notes are limited to 2,000 characters.");
      return updatePathwayMilestones(pathwayId, (milestones) => {
        if (!milestones.some((milestone) => milestone.id === milestoneId)) throw new Error("Milestone not found.");
        return milestones.map((milestone) => milestone.id === milestoneId ? {
          ...milestone, completed: true, completedAt: Date.now(),
          completionNotes: completionNotes?.trim() || undefined, updatedAt: Date.now(),
        } : milestone);
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const uncompleteMilestoneMutation = useMutation({
    mutationFn: async ({ pathwayId, milestoneId }: { pathwayId: string; milestoneId: string }) => {
      return updatePathwayMilestones(pathwayId, (milestones) => {
        if (!milestones.some((milestone) => milestone.id === milestoneId)) throw new Error("Milestone not found.");
        return milestones.map((milestone) => milestone.id === milestoneId
          ? { ...milestone, completed: false, completedAt: undefined, completionNotes: undefined, updatedAt: Date.now() } : milestone);
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const removeMilestoneMutation = useMutation({
    mutationFn: async ({ pathwayId, milestoneId }: { pathwayId: string; milestoneId: string }) => {
      return updatePathwayMilestones(pathwayId, (milestones) => {
        if (!milestones.some((milestone) => milestone.id === milestoneId)) throw new Error("Milestone not found.");
        return milestones.filter((milestone) => milestone.id !== milestoneId);
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const postScenarioToFeedMutation = useMutation({
    mutationFn: async (input: { pathway: Pathway; milestone: PathwayMilestone; userId: string }): Promise<Post> => {
      if (!ownerId || input.userId !== ownerId) throw new Error("The active account does not own this pathway.");
      const stored = await idb.getStrict<Pathway>("pathways", input.pathway.id);
      if (!stored || stored.authorId !== ownerId) throw new Error("Pathway not found for the active account.");
      const milestone = stored.milestones?.find((item) => item.id === input.milestone.id);
      if (!milestone || !milestone.cognitiveScenario?.trim()) {
        throw new Error("This milestone has no saved cognitive scenario to post.");
      }
      const post: Post = {
        id: crypto.randomUUID(),
        localOwnerId: ownerId,
        userId: ownerId,
        topicId: stored.category || "general",
        title: `Daily cognitive scenario: ${milestone.title}`,
        content: milestone.cognitiveScenario.trim(),
        postType: "post",
        brainId: milestone.linkedBrainId,
        reactions: { repost: 0 },
        commentCount: 0,
        createdAt: Date.now(),
      };
      await idb.putStrict("posts", post);
      // Telemetry is unavailable during the privacy gate. A completed local
      // write must never be reported as a failed post because analytics 403s.
      void trackEvent("pathway_scenario_posted", {
        pathwayId: stored.id, milestoneId: milestone.id, postId: post.id,
      }).catch(() => undefined);
      void queryClient.invalidateQueries({ queryKey: ["posts"] });
      return post;
    },
  });

  return {
    pathways,
    isLoading,
    createPathway: createPathwayMutation.mutateAsync,
    forkPathway: (id: string, newTitle: string, newDesc: string) => forkPathwayMutation.mutateAsync({ id, newTitle, newDesc }),
    addMilestone: (pathwayId: string, title: string) => addMilestoneMutation.mutateAsync({ pathwayId, title }),
    renameMilestone: (pathwayId: string, milestoneId: string, title: string) => renameMilestoneMutation.mutateAsync({ pathwayId, milestoneId, title }),
    attachBrainToMilestone: (pathwayId: string, milestoneId: string, brainId: string | undefined) => attachBrainToMilestoneMutation.mutateAsync({ pathwayId, milestoneId, brainId }),
    setCognitiveScenario: (pathwayId: string, milestoneId: string, scenario: string) => setCognitiveScenarioMutation.mutateAsync({ pathwayId, milestoneId, scenario }),
    completeMilestone: (pathwayId: string, milestoneId: string, completionNotes?: string) => completeMilestoneMutation.mutateAsync({ pathwayId, milestoneId, completionNotes }),
    uncompleteMilestone: (pathwayId: string, milestoneId: string) => uncompleteMilestoneMutation.mutateAsync({ pathwayId, milestoneId }),
    removeMilestone: (pathwayId: string, milestoneId: string) => removeMilestoneMutation.mutateAsync({ pathwayId, milestoneId }),
    postScenarioToFeed: (pathway: Pathway, milestone: PathwayMilestone, userId: string) =>
      postScenarioToFeedMutation.mutateAsync({ pathway, milestone, userId }),
    isPostingScenario: postScenarioToFeedMutation.isPending,
    refresh: () => queryClient.invalidateQueries({ queryKey }),
  };
}
