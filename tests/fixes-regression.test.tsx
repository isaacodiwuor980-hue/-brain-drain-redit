/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import viteConfig from "../vite.config";
import { WizardModal } from "../WizardModal";
import { BranchManagerSidebar } from "../BranchManagerSidebar";
import { PostCreator } from "../feed/PostCreator";
import { SearchPage } from "../pages/SearchPage";
import { ProfilePage } from "../pages/ProfilePage";
import { useSkills } from "../hooks/use-skills";
import { EditProfileModal } from "../profile/EditProfileModal";
import { buildProfilePatch } from "../lib/profile-patch";
import { ImportModal } from "../ImportModal";
import { ShareModal } from "../library/ShareModal";
import PersonalityTestPage from "../pages/PersonalityTestPage";
import { useShortcuts } from "../hooks/use-shortcuts";
import { ThemeProvider } from "../lib/theme";
import { personalityApi } from "../lib/api/community";
import { renderDataQualityPage } from "../lib/data-quality-page";
import { idb } from "../lib/db";
import type { BrainData, Branch, Node, UserProfile } from "../lib/types";

const defaultProfile: UserProfile = {
  id: "u1",
  username: "@alice",
  displayName: "Alice",
  bio: "Builder",
  followerCount: 0,
  followingCount: 0,
};

const mocks = vi.hoisted(() => ({
  user: { id: "u1", uid: "u1", displayName: "Alice", email: "alice@example.com", photoURL: null },
  profile: {
    id: "u1",
    username: "@alice",
    displayName: "Alice",
    bio: "Builder",
    followerCount: 0,
    followingCount: 0,
  } as UserProfile,
  toast: vi.fn(),
  setLocation: vi.fn(),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: mocks.user, profile: mocks.profile, isGuest: false, loading: false }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/search", mocks.setLocation],
  useSearch: () => "q=bob",
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({ communities: [] }),
}));
vi.mock("@/hooks/use-profile", () => ({
  useProfile: () => ({ profile: mocks.profile, isLoading: false, updateProfile: vi.fn() }),
}));
vi.mock("@/hooks/use-missions", () => ({
  useMissions: () => ({ missions: [], milestones: [], isLoading: false }),
}));
vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({ brains: [], deleteBrain: vi.fn(), exportData: vi.fn() }),
}));
vi.mock("@/hooks/use-discover", () => ({
  useUserSearch: () => ({
    data: [{ id: "u2", username: "bob_builder", displayName: "Bob Builder", avatarUrl: null, followerCount: 2 }],
    isLoading: false,
    isError: false,
  }),
  useFollowUser: () => ({
    isFeatureEnabled: false,
    isPending: false,
    mutate: vi.fn(),
  }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.profile = { ...defaultProfile };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("regression fixes", () => {
  it("renders title and Post Note submit button when PostCreator is in note mode", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PostCreator isOpen postType="note" onClose={vi.fn()} onPostCreated={vi.fn()} />
        </QueryClientProvider>,
      );
    });
    expect(document.body.textContent).toContain("Create a Note");
    const submitBtn = document.getElementById("btn-submit-note") as HTMLButtonElement | null;
    expect(submitBtn).not.toBeNull();
    expect(submitBtn?.disabled).toBe(true);

    const addTextBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Add Text"));
    expect(addTextBtn).toBeDefined();
    await act(async () => addTextBtn?.click());

    const textarea = document.body.querySelector('textarea[placeholder*="text note"]') as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Inline note content");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect((document.getElementById("btn-submit-note") as HTMLButtonElement | null)?.disabled).toBe(false);
  });

  it("includes a People tab trigger and displays matching users in SearchPage", async () => {
    window.history.replaceState({}, "", "/search?q=bob");
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <SearchPage />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const tabsText = [...container.querySelectorAll('[role="tab"]')].map((el) => el.textContent ?? "");
    expect(tabsText.some((t) => t.includes("People (1)"))).toBe(true);
    expect(container.textContent).toContain("Bob Builder");
    expect(container.textContent).toContain("@bob_builder");
  });

  it("removes fabricated placeholder cards from ProfilePage Mentions and Favorites", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ProfilePage />
        </QueryClientProvider>,
      );
    });
    expect(container.textContent).not.toContain("Cognitive Architecture Base");
    expect(container.textContent).not.toContain("what are your thoughts on cognitive structures?");
  });

  it("reads /api/v1/search/skills recordId and authorName fields in useSkills", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{
          recordId: "skill-1",
          kind: "skill",
          title: "Brake Pad Replacement",
          domain: "AUTO",
          make: "TOYOTA",
          model: "COROLLA",
          year: 2015,
          part: "FRONT_BRAKE",
          version: "v1",
          authorName: "Master Tech",
          authorYearsExperience: 12,
          status: "published",
          matchLayer: "keyword",
        }],
      }),
    }));
    let api!: ReturnType<typeof useSkills>;
    function Probe() {
      const value = useSkills();
      useEffect(() => { api = value; });
      return null;
    }
    await act(async () => {
      root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
    });
    let results: Awaited<ReturnType<typeof api.searchPublic>> = [];
    await act(async () => {
      results = await api.searchPublic({ query: "brake" });
    });
    expect(results[0]).toMatchObject({
      recordId: "skill-1",
      authorName: "Master Tech",
      authorYearsExperience: 12,
    });
  });

  it("EditProfileModal sends only schema-safe patch fields and omits non-persisted toggles", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const richProfile: UserProfile = {
      ...defaultProfile,
      bookmarkedPostIds: ["p1"],
      coverUrl: "https://cdn.example/cover.png",
      personalDetails: {
        languages: ["English", ""],
        websiteLinks: ["https://alice.example"],
      },
    };
    await act(async () => {
      root.render(
        <EditProfileModal isOpen onClose={vi.fn()} profile={richProfile} onSave={onSave} />,
      );
    });
    expect(document.body.textContent).not.toContain("Open to Work");
    expect(document.body.textContent).not.toContain("Hire Me Button");
    expect(document.body.textContent).not.toContain("Timezone");

    const saveBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.toLowerCase().includes("save changes"),
    );
    expect(saveBtn).toBeDefined();
    await act(async () => saveBtn?.click());

    expect(onSave).toHaveBeenCalledTimes(1);
    const submitted = onSave.mock.calls[0][0] as Partial<UserProfile>;
    const sanitized = buildProfilePatch(submitted);
    expect(sanitized).not.toHaveProperty("id");
    expect(sanitized).not.toHaveProperty("followerCount");
    expect(sanitized).not.toHaveProperty("followingCount");
    expect(sanitized).not.toHaveProperty("bookmarkedPostIds");
    expect(sanitized.personalDetails).toEqual({
      languages: ["English"],
      websiteLinks: ["https://alice.example"],
    });
  });

  it("ProfilePage renders valid HTTP/HTTPS profile links and neutralizes unsafe schemes", async () => {
    mocks.profile = {
      ...defaultProfile,
      personalDetails: {
        websiteLinks: ["https://valid.example", "javascript:alert(1)"],
        socialLinks: ["example.org/me"],
      },
    };
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ProfilePage />
        </QueryClientProvider>,
      );
    });
    const anchors = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(anchors).toContain("https://valid.example/");
    expect(anchors).toContain("https://example.org/me");
    expect(anchors.some((href) => href?.startsWith("javascript:"))).toBe(false);
    expect(container.textContent).toContain("javascript:alert(1)");
  });

  it("renderDataQualityPage escapes injected origin HTML and script breakouts", () => {
    const html = renderDataQualityPage({ origin: 'https://x.test/"><script>alert(1)</script>' });
    expect(html).not.toContain('"><script>alert(1)</script>');
    expect(html).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("\\u003c/script>");
  });

  it("ImportModal handles checkbox clicks without double-toggling and sanitizes imported brains", async () => {
    vi.spyOn(idb, "get").mockResolvedValue(undefined);
    vi.spyOn(idb, "getStrict").mockResolvedValue(undefined);
    const onImport = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root.render(<ImportModal isOpen onClose={vi.fn()} onImport={onImport} />);
    });

    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();

    const payload = {
      brains: [
        {
          id: "orig-brain",
          title: "Imported Logic",
          category: "Decision",
          description: "desc",
          created_at: 100,
          root_node_id: "n1",
          repo_status: "public_repo",
          cloudRevision: 9,
          isDevelopmentSample: true,
          localOwnerId: "other-user",
          __cloudMetadataOnly: true,
        },
      ],
      nodes: [
        {
          id: "n1",
          brain_id: "orig-brain",
          node_type: "question",
          question_text: "Ready?",
          if_true_node_id: "n2",
          if_false_node_id: null,
          branch_id: "secret-branch",
          forked_from_node_id: "upstream-n1",
          localOwnerId: "other-user",
        },
        {
          id: "n2",
          brain_id: "orig-brain",
          node_type: "outcome",
          result_text: "Go",
          next_steps: "",
        },
      ],
    };
    const file = new File([JSON.stringify(payload)], "brains.json", { type: "application/json" });
    Object.defineProperty(input!, "files", { value: [file], configurable: true });
    await act(async () => {
      input!.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
    });

    const checkbox = document.body.querySelector('[role="checkbox"]') as HTMLButtonElement | null;
    expect(checkbox).not.toBeNull();
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");
    // Single click on checkbox unchecks once (no parent row double-toggle).
    await act(async () => checkbox?.click());
    expect(checkbox?.getAttribute("aria-checked")).toBe("false");
    await act(async () => checkbox?.click());
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");

    const digestBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Digest & Sync"));
    await act(async () => digestBtn?.click());

    expect(onImport).toHaveBeenCalledTimes(1);
    const imported = onImport.mock.calls[0][0] as BrainData[];
    expect(imported).toHaveLength(1);
    expect(imported[0].brain.id).not.toBe("orig-brain");
    expect(imported[0].brain.repo_status).toBe("private");
    expect(imported[0].brain).not.toHaveProperty("cloudRevision");
    expect(imported[0].brain).not.toHaveProperty("isDevelopmentSample");
    expect(imported[0].brain).not.toHaveProperty("localOwnerId");
    expect(imported[0].brain).not.toHaveProperty("__cloudMetadataOnly");
    expect(imported[0].nodes[0].id).not.toBe("n1");
    expect(imported[0].nodes[0].brain_id).toBe(imported[0].brain.id);
    expect(imported[0].brain.root_node_id).toBe(imported[0].nodes[0].id);
    expect(imported[0].nodes[0].if_true_node_id).toBe(imported[0].nodes[1].id);
    expect(imported[0].nodes[0]).not.toHaveProperty("branch_id");
    expect(imported[0].nodes[0]).not.toHaveProperty("forked_from_node_id");
  });

  it("ShareModal exports only the active branch snapshot rather than mixing all branch nodes", async () => {
    const branch: Branch = { id: "br-main", brain_id: "b1", name: "main", isMain: true, root_node_id: "q1", created_at: 1 };
    const brain = {
      id: "b1",
      localOwnerId: "u1",
      title: "Branch Brain",
      category: "Decision",
      description: "",
      created_at: 1,
      root_node_id: "q1",
    };
    const mainNode: Node = { id: "q1", brain_id: "b1", branch_id: "br-main", localOwnerId: "u1", node_type: "question", question_text: "Main Q?" };
    vi.spyOn(idb, "getAllStrict").mockResolvedValue([branch]);
    const snapSpy = vi.spyOn(idb, "readLocalBrainBranchSnapshot").mockResolvedValue({
      brain,
      branch,
      nodes: [mainNode],
      rootNodeId: "q1",
    });
    const allByIndexSpy = vi.spyOn(idb, "getAllByIndex");
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });

    await act(async () => {
      root.render(<ShareModal isOpen onClose={vi.fn()} brain={brain} />);
    });
    const btn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Create portable link"));
    expect(btn).toBeDefined();
    await act(async () => btn?.click());

    expect(snapSpy).toHaveBeenCalledWith("b1", "br-main", "u1");
    expect(allByIndexSpy).not.toHaveBeenCalled();
  });

  it("PersonalityTestPage renders fallback result when read-after-write get() returns null", async () => {
    vi.spyOn(personalityApi, "get").mockResolvedValue(null);
    vi.spyOn(personalityApi, "submit").mockResolvedValue({
      ok: true,
      testVersion: "bfi10-v1",
      scores: {
        extraversion: "4.00",
        agreeableness: "3.50",
        conscientiousness: "4.50",
        neuroticism: "2.00",
        openness: "5.00",
      },
    });
    await act(async () => {
      root.render(<PersonalityTestPage />);
    });
    const startBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Start test"));
    expect(startBtn).toBeDefined();
    await act(async () => startBtn?.click());

    for (let i = 0; i < 10; i++) {
      const agreeBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Agree") && !b.textContent?.includes("Strongly"));
      expect(agreeBtn).toBeDefined();
      await act(async () => {
        agreeBtn?.click();
        await new Promise((r) => setTimeout(r, 270));
      });
    }
    await vi.waitFor(() => expect(container.textContent).toContain("Your Big Five Profile"));
    expect(container.textContent).toContain("4.00");
  });

  it("uses Rolldown codeSplitting.groups in vite.config.ts without deprecated chunk keys", () => {
    const output = (viteConfig.build as { rolldownOptions?: { output?: unknown } } | undefined)
      ?.rolldownOptions?.output;
    expect(output && !Array.isArray(output)).toBe(true);
    if (output && typeof output === "object" && !Array.isArray(output)) {
      expect("advancedChunks" in output).toBe(false);
      expect("manualChunks" in output).toBe(false);
      const codeSplitting = (output as { codeSplitting?: { groups?: Array<{ name: string }> } }).codeSplitting;
      expect(codeSplitting?.groups?.map((g) => g.name)).toEqual([
        "react-vendor",
        "tanstack",
        "wouter",
        "date-fns",
        "radix-shell",
        "radix-lazy",
      ]);
    }
  });

  it("removes fabricated sidebar handles/names and keeps accurate thread modal copy", () => {
    const shell = readFileSync(resolve(process.cwd(), "layout/AppShell.tsx"), "utf8");
    const rail = readFileSync(resolve(process.cwd(), "layout/DiscoverRail.tsx"), "utf8");
    for (const content of [shell, rail]) {
      expect(content).not.toContain("@alice_dev");
      expect(content).not.toContain("@bob_builder");
      expect(content).not.toContain("@physics_fan");
      expect(content).not.toContain("Sarah Connor");
      expect(content).not.toContain("John Smith");
      expect(content).not.toContain("Emma Watson");
    }
    expect(rail).toContain("Explore Circles");
    expect(rail).toContain("Find people");

    const threadModal = readFileSync(resolve(process.cwd(), "feed/CommentThreadModal.tsx"), "utf8");
    expect(threadModal).not.toContain("House / Mouth votes");
  });

  it("does not use blocking window.prompt in BranchManagerSidebar", async () => {
    const branchSource = readFileSync(resolve(process.cwd(), "BranchManagerSidebar.tsx"), "utf8");
    expect(branchSource).not.toMatch(/\bprompt\s*\(/);
    await act(async () => {
      root.render(
        <BranchManagerSidebar
          isOpen
          onClose={vi.fn()}
          brainId="b1"
          branches={[{ id: "br-main", brain_id: "b1", name: "main", isMain: true, root_node_id: "q1", created_at: 1 }]}
          activeBranch="main"
          onSwitchBranch={vi.fn()}
          onCreateBranch={vi.fn()}
          onDeleteBranch={vi.fn()}
          onRenameBranch={vi.fn()}
        />,
      );
    });
    expect(document.body.textContent).toContain("Branch Management");
  });

  it("resets WizardModal summary and brainType when closed and reopened", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(<WizardModal isOpen onClose={onClose} onSave={vi.fn()} />);
    });

    const summaryInput = [...document.body.querySelectorAll("input")].find(
      (i) => i.placeholder.includes("One-line summary"),
    ) as HTMLInputElement | undefined;
    expect(summaryInput).toBeDefined();

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(summaryInput, "Unsaved summary");
      summaryInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(window.__isAppDirty).toBe(true);

    const cancelBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Cancel");
    await act(async () => cancelBtn?.click());

    const discardBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Discard Changes");
    expect(discardBtn).toBeDefined();
    await act(async () => discardBtn?.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(window.__isAppDirty).toBe(false);

    await act(async () => {
      root.render(<WizardModal isOpen={false} onClose={onClose} onSave={vi.fn()} />);
    });
    await act(async () => {
      root.render(<WizardModal isOpen onClose={onClose} onSave={vi.fn()} />);
    });
    const reopenedSummary = [...document.body.querySelectorAll("input")].find(
      (i) => i.placeholder.includes("One-line summary"),
    ) as HTMLInputElement | undefined;
    expect(reopenedSummary?.value).toBe("");
    expect(window.__isAppDirty).toBe(false);
  });

  it("ProfilePage back button provides an explicit type and accessible label", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ProfilePage />
        </QueryClientProvider>,
      );
    });
    const backButton = container.querySelector('button[aria-label="Go back"]') as HTMLButtonElement | null;
    expect(backButton).not.toBeNull();
    expect(backButton?.type).toBe("button");
  });

  it("useShortcuts safely ignores synthetic keydowns without key and keydowns inside select elements", async () => {
    function ShortcutHost() {
      useShortcuts();
      return <select aria-label="Filter"><option value="a">A</option></select>;
    }
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ShortcutHost />
        </ThemeProvider>,
      );
    });
    const select = container.querySelector("select")!;
    expect(() => {
      window.dispatchEvent(new Event("keydown"));
      select.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    }).not.toThrow();
    expect(mocks.setLocation).not.toHaveBeenCalled();
  });

  it("PersonalityTestPage prevents duplicate final submissions and clears responses on retake", async () => {
    vi.spyOn(personalityApi, "get").mockResolvedValue(null);
    let resolveSubmit: ((value: {
      ok: true;
      testVersion: string;
      scores: {
        extraversion: string;
        agreeableness: string;
        conscientiousness: string;
        neuroticism: string;
        openness: string;
      };
    }) => void) | null = null;
    const submitSpy = vi.spyOn(personalityApi, "submit").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    await act(async () => {
      root.render(<PersonalityTestPage />);
    });
    const startBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Start test"),
    );
    await act(async () => startBtn?.click());

    for (let i = 0; i < 9; i++) {
      const agreeBtn = [...container.querySelectorAll("button")].find(
        (b) => b.textContent?.includes("Agree") && !b.textContent?.includes("Strongly"),
      );
      await act(async () => {
        agreeBtn?.click();
        await new Promise((r) => setTimeout(r, 270));
      });
    }

    // Question 10: double-click before auto-advance fires, then click while submitting.
    const q10AgreeBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Agree") && !b.textContent?.includes("Strongly"),
    );
    const q10NeutralBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Neutral"),
    );
    await act(async () => {
      q10AgreeBtn?.click();
      q10NeutralBtn?.click();
      await new Promise((r) => setTimeout(r, 270));
    });
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0]?.[0]?.o2r).toBe(3);

    // Clicking again while submitting is ignored.
    await act(async () => {
      q10AgreeBtn?.click();
    });
    expect(submitSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSubmit?.({
        ok: true,
        testVersion: "bfi10-v1",
        scores: {
          extraversion: "4.00",
          agreeableness: "3.50",
          conscientiousness: "4.50",
          neuroticism: "2.00",
          openness: "4.00",
        },
      });
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Your Big Five Profile"));

    const retakeBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retake"),
    );
    await act(async () => retakeBtn?.click());

    const startAgainBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retake test") || b.textContent?.includes("Start test"),
    );
    await act(async () => startAgainBtn?.click());

    expect(container.textContent).toContain("Question 1 of 10");
    expect(container.querySelectorAll("button.border-violet-500")).toHaveLength(0);
  });
});
