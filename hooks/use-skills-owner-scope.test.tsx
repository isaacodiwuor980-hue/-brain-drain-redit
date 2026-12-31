/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  user: { id: "user-a", uid: "user-a" } as { id: string; uid: string } | null,
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  deleteStrict: vi.fn(),
  getAllByIndex: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/db", () => ({
  idb: {
    getAllStrict: m.getAllStrict,
    getStrict: m.getStrict,
    putStrict: m.putStrict,
    deleteStrict: m.deleteStrict,
    getAllByIndex: m.getAllByIndex,
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));

import { useSkills } from "./use-skills";

beforeEach(() => {
  vi.resetAllMocks();
  m.user = { id: "user-a", uid: "user-a" };
  m.getAllStrict.mockResolvedValue([]);
  m.putStrict.mockResolvedValue(undefined);
  m.deleteStrict.mockResolvedValue(undefined);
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
    await new Promise((resolve) => setTimeout(resolve, 0));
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

function localSkill(id: string, localOwnerId: string) {
  return {
    id,
    localOwnerId,
    title: id,
    domain: "general",
    version: "v1",
    authorName: "Test author",
    status: "private",
    createdAt: 1,
    steps: [],
  };
}

describe("private skill account isolation", () => {
  it("returns only skills explicitly owned by the active account", async () => {
    m.getAllStrict.mockResolvedValue([
      localSkill("mine", "user-a"),
      localSkill("theirs", "user-b"),
      { ...localSkill("legacy", "user-a"), localOwnerId: undefined },
    ]);
    const mounted = await mountSkills();
    try {
      await act(async () => {
        await vi.waitFor(() => expect(mounted.api.skills.map((skill) => skill.id)).toEqual(["mine"]));
      });
      expect(m.getAllStrict).toHaveBeenCalledWith("skills");
    } finally {
      await mounted.unmount();
    }
  });

  it("refuses to create a skill from another account's Brain", async () => {
    m.getStrict.mockResolvedValue({ id: "brain-b", localOwnerId: "user-b", title: "Other Brain" });
    const mounted = await mountSkills();
    try {
      await act(async () => {
        await expect(mounted.api.createSkillFromBrain({ brainId: "brain-b", skillMetadata: {} }))
          .rejects.toThrow("This brain belongs to another or unverified account");
      });
      expect(m.getAllByIndex).not.toHaveBeenCalled();
      expect(m.putStrict).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it("stamps the active owner onto a skill created from their Brain", async () => {
    const brain = { id: "brain-a", localOwnerId: "user-a", title: "My Brain", category: "General" };
    const nodes = [
      {
        id: "node-a",
        brain_id: "brain-a",
        node_type: "outcome",
        result_text: "Check the result",
        localOwnerId: "user-a",
      },
    ];
    m.getStrict.mockResolvedValue(brain);
    m.getAllStrict.mockImplementation(async (store: string) => store === "nodes" ? nodes : []);
    const mounted = await mountSkills();
    try {
      let created: Awaited<ReturnType<typeof mounted.api.createSkillFromBrain>> | undefined;
      await act(async () => {
        created = await mounted.api.createSkillFromBrain({ brainId: "brain-a", skillMetadata: {} });
      });
      expect(created?.localOwnerId).toBe("user-a");
      expect(m.putStrict).toHaveBeenCalledWith("skills", expect.objectContaining({
        id: "user-a:brain-a-skill-v1",
        localOwnerId: "user-a",
        status: "private",
      }));
    } finally {
      await mounted.unmount();
    }
  });

  it("does not allow another account to submit or delete a private skill", async () => {
    m.getStrict.mockResolvedValue(localSkill("skill-b", "user-b"));
    const mounted = await mountSkills();
    try {
      await act(async () => {
        await expect(mounted.api.submitForReview("skill-b")).rejects.toThrow("Skill not found");
        await expect(mounted.api.deleteSkill("skill-b")).rejects.toThrow("Skill not found");
      });
      expect(m.putStrict).not.toHaveBeenCalled();
      expect(m.deleteStrict).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });
});
