import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import type { Mission, Milestone } from "../lib/types";
import { idb } from "../lib/db";
import { formatLocalDate } from "../lib/local-date";

const EMPTY_MISSIONS_DATA: { missions: Mission[]; milestones: Milestone[] } = {
  missions: [],
  milestones: [],
};

export function useMissions() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = ["missionsData", ownerId ?? "signed-out"];
  const remindersKey = ["missions", ownerId ?? "signed-out"];
  const invalidateMissions = () => {
    void queryClient.invalidateQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey: remindersKey });
  };

  const { data: { missions, milestones } = EMPTY_MISSIONS_DATA, isLoading } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return { missions: [], milestones: [] };
      const [storedMissions, storedMilestones] = await Promise.all([
        idb.getAllStrict<Mission>("missions"),
        idb.getAllStrict<Milestone>("milestones"),
      ]);
      const ownedMissions = storedMissions.filter((mission) =>
        mission.localOwnerId === ownerId &&
        (import.meta.env.DEV || (
          mission.isDevelopmentSample !== true &&
          !mission.description.startsWith("Development sample:") &&
          mission.title !== "Master React Architecture" &&
          mission.title !== "Build a SaaS Product"
        ))
      );
      const missionIds = new Set(ownedMissions.map((mission) => mission.id));
      const ownedMilestones = storedMilestones.filter(
        (milestone) => milestone.localOwnerId === ownerId && missionIds.has(milestone.missionId),
      );

      if (ownedMissions.length === 0 && import.meta.env.DEV) {
        const seedOne = crypto.randomUUID();
        const seedTwo = crypto.randomUUID();
        const seedMissions: Mission[] = [
          {
            id: seedOne,
            isDevelopmentSample: true,
            localOwnerId: ownerId,
            title: "Master React Architecture",
            description: "Development sample: explore advanced React patterns.",
            category: "Learning",
            status: "active",
            progress: 0,
            xpReward: 200,
            createdAt: Date.now(),
          },
          {
            id: seedTwo,
            isDevelopmentSample: true,
            localOwnerId: ownerId,
            title: "Build a SaaS Product",
            description: "Development sample: progress from concept to a tested MVP.",
            category: "Business",
            status: "active",
            progress: 0,
            xpReward: 500,
            createdAt: Date.now(),
          },
        ];
        const seedMilestones: Milestone[] = [
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedOne, title: "Learn Design Patterns", completed: false, order: 0 },
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedOne, title: "Build a complex project", completed: false, order: 1 },
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedOne, title: "Write a technical post", completed: false, order: 2 },
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedTwo, title: "Market Research", completed: false, order: 0 },
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedTwo, title: "MVP Development", completed: false, order: 1 },
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedTwo, title: "Beta Testing", completed: false, order: 2 },
          { id: crypto.randomUUID(), isDevelopmentSample: true, localOwnerId: ownerId, missionId: seedTwo, title: "Launch", completed: false, order: 3 },
        ];
        await Promise.all([
          idb.putAllStrict("missions", seedMissions),
          idb.putAllStrict("milestones", seedMilestones),
        ]);
        return { missions: seedMissions, milestones: seedMilestones };
      }

      return { missions: ownedMissions, milestones: ownedMilestones };
    },
  });

  const createMissionMutation = useMutation({
    mutationFn: async (data: Omit<Mission, "id" | "createdAt" | "progress"> & { milestones: string[] }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a mission.");
      const title = data.title.trim();
      const description = data.description.trim();
      const milestoneTitles = data.milestones.map((item) => item.trim());
      if (!title || title.length > 120 || description.length > 2000 ||
          milestoneTitles.length > 100 || milestoneTitles.some((item) => !item || item.length > 160)) {
        throw new Error("Enter a mission title, valid description and milestones (up to 100).");
      }
      const missionId = crypto.randomUUID();
      const today = formatLocalDate();
      const newMission: Mission = {
        id: missionId,
        title,
        description,
        category: data.category,
        status: data.status,
        targetDate: data.targetDate,
        localOwnerId: ownerId,
        createdAt: Date.now(),
        progress: 0,
        xpReward: 0,
        courseId: data.courseId,
        repeatsDaily: data.repeatsDaily,
        lastDailyReset: data.repeatsDaily ? (data.lastDailyReset ?? today) : data.lastDailyReset,
        attachment: data.attachment,
      };
      const newMilestones: Milestone[] = milestoneTitles.map((milestoneTitle, index) => ({
        id: crypto.randomUUID(),
        localOwnerId: ownerId,
        missionId,
        title: milestoneTitle,
        completed: false,
        order: index,
      }));
      await idb.saveMissionWithMilestones(newMission, newMilestones, ownerId);
    },
    onSuccess: invalidateMissions,
  });

  const updateMissionMutation = useMutation({
    mutationFn: async ({ id, changes }: { id: string; changes: Partial<Mission> }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before updating a mission.");
      const mission = await idb.getStrict<Mission>("missions", id);
      if (!mission || mission.localOwnerId !== ownerId) throw new Error("Mission not found.");
      const allowed = new Set(["title", "description", "category", "status", "targetDate", "repeatsDaily", "lastDailyReset", "attachment"]);
      if (Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new Error("Mission identity, progress and reward fields cannot be edited directly.");
      }
      const safeChanges: Partial<Mission> = {};
      if (changes.title !== undefined) {
        const title = changes.title.trim();
        if (!title || title.length > 120) throw new Error("Mission title must be 1–120 characters.");
        safeChanges.title = title;
      }
      if (changes.description !== undefined) {
        if (changes.description.length > 2000) throw new Error("Mission description is too long.");
        safeChanges.description = changes.description.trim();
      }
      if (changes.category !== undefined) safeChanges.category = changes.category;
      if (changes.status !== undefined) safeChanges.status = changes.status;
      if ("targetDate" in changes) safeChanges.targetDate = changes.targetDate;
      if (changes.repeatsDaily !== undefined) safeChanges.repeatsDaily = changes.repeatsDaily;
      if (changes.lastDailyReset !== undefined) safeChanges.lastDailyReset = changes.lastDailyReset;
      if ("attachment" in changes) safeChanges.attachment = changes.attachment;
      const merged: Mission = { ...mission, ...safeChanges, id: mission.id, localOwnerId: ownerId };
      if ("targetDate" in changes && changes.targetDate === undefined) {
        delete merged.targetDate;
      }
      if ("attachment" in changes && changes.attachment === undefined) {
        delete merged.attachment;
      }
      await idb.putStrict("missions", merged);
    },
    onSuccess: invalidateMissions,
  });

  const toggleMilestoneMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before updating a milestone.");
      await idb.toggleOwnedMissionMilestone(id, ownerId);
    },
    onSuccess: invalidateMissions,
  });

  const updateMilestoneMutation = useMutation({
    mutationFn: async ({ id, changes }: { id: string; changes: Partial<Milestone> }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before editing a milestone.");
      const milestone = await idb.getStrict<Milestone>("milestones", id);
      if (!milestone || milestone.localOwnerId !== ownerId) throw new Error("Milestone not found.");
      const mission = await idb.getStrict<Mission>("missions", milestone.missionId);
      if (!mission || mission.localOwnerId !== ownerId) throw new Error("Mission not found.");
      const allowed = new Set(["title", "order", "notes", "habitId", "resources"]);
      if (Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new Error("Milestone ownership and completion fields cannot be edited directly.");
      }
      const safeChanges: Partial<Milestone> = {};
      if (changes.title !== undefined) {
        const title = changes.title.trim();
        if (!title || title.length > 160) throw new Error("Milestone title must be 1–160 characters.");
        safeChanges.title = title;
      }
      if (changes.order !== undefined) {
        if (!Number.isInteger(changes.order) || changes.order < 0) throw new Error("Milestone order is invalid.");
        safeChanges.order = changes.order;
      }
      if (changes.notes !== undefined) {
        if (changes.notes.length > 2000) throw new Error("Milestone notes are too long.");
        safeChanges.notes = changes.notes.trim();
      }
      if (changes.habitId !== undefined) safeChanges.habitId = changes.habitId;
      if (changes.resources !== undefined) {
        const valid = changes.resources.every(
          (r) =>
            r.ref.length > 0 &&
            r.ref.length <= 2048 &&
            r.label.length <= 160 &&
            (r.kind === "brain" || r.kind === "post" || (r.kind === "link" && /^https?:\/\//i.test(r.ref))),
        );
        if (!valid || changes.resources.length > 20) throw new Error("A milestone can hold up to 20 valid attachments.");
        safeChanges.resources = changes.resources;
      }
      await idb.putStrict("milestones", { ...milestone, ...safeChanges, id: milestone.id, missionId: milestone.missionId, localOwnerId: ownerId });
    },
    onSuccess: invalidateMissions,
  });

  const completeMissionMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before completing a mission.");
      const mission = await idb.getStrict<Mission>("missions", id);
      if (!mission || mission.localOwnerId !== ownerId) throw new Error("Mission not found.");
      const today = formatLocalDate();
      const updated: Mission = mission.repeatsDaily
        ? { ...mission, status: "active", progress: 100, lastDailyReset: today }
        : { ...mission, status: "completed", progress: 100 };
      await idb.putStrict("missions", updated);
    },
    onSuccess: invalidateMissions,
  });

  const deleteMissionMutation = useMutation({
    mutationFn: async (missionId: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before deleting a mission.");
      await idb.deleteMissionWithMilestones(missionId, ownerId);
    },
    onSuccess: invalidateMissions,
  });

  const resetDailyMissions = useMutation({
    mutationFn: async () => {
      if (!ownerId) return;
      const today = formatLocalDate();
      const allMissions = await idb.getAllStrict<Mission>("missions");
      const toReset = allMissions.filter((mission) => {
        if (mission.localOwnerId !== ownerId || !mission.repeatsDaily || mission.progress <= 0) return false;
        const effectiveLastReset = mission.lastDailyReset ??
          (Number.isFinite(mission.createdAt) ? formatLocalDate(mission.createdAt) : undefined);
        return Boolean(effectiveLastReset && effectiveLastReset < today);
      });
      for (const mission of toReset) {
        await idb.resetOwnedDailyMission(mission.id, ownerId, today);
      }
    },
    onSuccess: invalidateMissions,
  });

  return {
    missions,
    milestones,
    isLoading,
    createMission: createMissionMutation.mutateAsync,
    updateMission: (id: string, changes: Partial<Mission>) => updateMissionMutation.mutateAsync({ id, changes }),
    completeMission: completeMissionMutation.mutateAsync,
    deleteMission: deleteMissionMutation.mutateAsync,
    toggleMilestone: toggleMilestoneMutation.mutateAsync,
    updateMilestone: (id: string, changes: Partial<Milestone>) => updateMilestoneMutation.mutateAsync({ id, changes }),
    resetDailyMissions: resetDailyMissions.mutateAsync,
    refresh: invalidateMissions,
  };
}
