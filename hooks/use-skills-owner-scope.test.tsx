/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  user: { id: "user-a", uid: "user-a" } as { id: string; uid: string } | null,
  getAll: vi.fn(),
  get: vi.fn(),
  getAllByIndex: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/db", () => ({
  idb: {
    getAll: m.getAll,
    get: m.get,
    getAllByIndex: m.getAllByIndex,
    put: m.put,
    delete: m.delete,
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));

import { useSkills } from "./use-skills";

afterEach(() => {
  vi.clearAllMocks();
  m.user = { id: "user-a", uid: "user-a" };
});

async function mountSkills() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let api!: ReturnType<typeof useSkills>;
  function Probe() {
    const value = useSkills();
    useEffect(() => { api = value; });
    return null;
  }
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  return {
    get api() { return api; },
    async unmount() {
      await act(async () => root.unmount());
      client.clear();
      element.remove();
    },
  };
}

describe("private skill account isolation", () => {
  it("returns only skills explicitly owned by the active account", async () => {
    m.getAll.mockResolvedValue([
      { id: "mine", localOwnerId: "user-a", title: "Mine" },
      { id: "theirs", localOwnerId: "user-b", title: "Theirs" },
      { id: "legacy", title: "Unowned legacy" },
    ]);
    const mounted = await mountSkills();
    try {
      await vi.waitFor(() => expect(mounted.api.skills.map((skill) => skill.id)).toEqual(["mine"]));
      expect(m.getAll).toHaveBeenCalledWith("skills");
    } finally {
      await mounted.unmount();
    }
  });

  it("refuses to create a skill from another account's Brain", async () => {
    m.get.mockResolvedValue({ id: "brain-b", localOwnerId: "user-b", title: "Other Brain" });
    const mounted = await mountSkills();
    try {
      await act(async () => {
        await expect(mounted.api.createSkillFromBrain({ brainId: "brain-b", skillMetadata: {} }))
          .rejects.toThrow("Only a Brain owned by the active account");
      });
      expect(m.getAllByIndex).not.toHaveBeenCalled();
      expect(m.put).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it("stamps the active owner onto a skill created from their Brain", async () => {
    m.get.mockResolvedValue({ id: "brain-a", localOwnerId: "user-a", title: "My Brain", category: "General" });
    m.getAllByIndex.mockResolvedValue([
      { id: "node-a", brain_id: "brain-a", node_type: "outcome", result_text: "Check the result" },
    ]);
    m.put.mockResolvedValue(undefined);
    const mounted = await mountSkills();
    try {
      let created: Awaited<ReturnType<typeof mounted.api.createSkillFromBrain>> | undefined;
      await act(async () => {
        created = await mounted.api.createSkillFromBrain({ brainId: "brain-a", skillMetadata: {} });
      });
      expect(created?.localOwnerId).toBe("user-a");
      expect(m.put).toHaveBeenCalledWith("skills", expect.objectContaining({
        id: "brain-a-skill-v1",
        localOwnerId: "user-a",
        status: "private",
      }));
    } finally {
      await mounted.unmount();
    }
  });

  it("does not allow another account to submit or delete a private skill", async () => {
    m.get.mockResolvedValue({ id: "skill-b", localOwnerId: "user-b", status: "private", title: "Other" });
    const mounted = await mountSkills();
    try {
      await act(async () => {
        await expect(mounted.api.submitForReview("skill-b")).rejects.toThrow("Skill not found");
        await expect(mounted.api.deleteSkill("skill-b")).rejects.toThrow("Skill not found");
      });
      expect(m.put).not.toHaveBeenCalled();
      expect(m.delete).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });
});
