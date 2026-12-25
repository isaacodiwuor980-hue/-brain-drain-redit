import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api-client";

const mockApi = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  request: vi.fn(),
}));

vi.mock("../api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api-client")>();
  return {
    ...actual,
    api: mockApi,
  };
});

import {
  createCircleChatChannel,
  decideCircleReport,
  evaluateCircleAdminAssistPreview,
  evaluateCircleBadge,
  isCircleParityFeatureDisabled,
  listCircleMedia,
  listCircleModerationQueue,
  listCircleRules,
  scheduleCirclePost,
  searchCircleContent,
  upsertCircleRule,
} from "./circle-parity";

const UUID = "10000000-0000-4000-8000-000000000001";

describe("circle parity client API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("recognizes FEATURE_DISABLED 404 errors", () => {
    const disabled = new ApiError("Disabled", 404, { code: "FEATURE_DISABLED" });
    expect(isCircleParityFeatureDisabled(disabled)).toBe(true);
    expect(isCircleParityFeatureDisabled(new Error("boom"))).toBe(false);
  });

  it("reads and validates Circle rules and upserts with Bearer auth", async () => {
    mockApi.get.mockResolvedValueOnce({
      source: "supabase",
      rules: [
        {
          id: UUID,
          sortOrder: 1,
          title: "Cite claims",
          description: "Attach source or reasoning.",
          version: 1,
        },
      ],
    });

    const rules = await listCircleRules("circle-1", "tok");
    expect(rules).toHaveLength(1);
    expect(rules[0].title).toBe("Cite claims");
    expect(mockApi.get).toHaveBeenCalledWith(
      "/api/communities/circle-1/rules",
      expect.objectContaining({
        cache: "no-store",
        headers: { Authorization: "Bearer tok" },
      }),
    );

    mockApi.request.mockResolvedValueOnce({ source: "supabase", ruleId: UUID });
    const savedId = await upsertCircleRule(
      "circle-1",
      { sortOrder: 1, title: "Cite claims" },
      "tok",
    );
    expect(savedId).toBe(UUID);
    expect(mockApi.request).toHaveBeenCalledWith(
      "/api/communities/circle-1/rules",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("lists Circle media and schedules posts with UUID Idempotency-Key", async () => {
    mockApi.get.mockResolvedValueOnce({
      source: "supabase",
      items: [
        {
          id: UUID,
          mediaKind: "file",
          title: "Study.pdf",
          description: "Reading packet",
          storagePath: "circle-1/study.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1200,
          isPinned: true,
          createdAt: "2026-12-22T00:00:00Z",
        },
      ],
    });
    const media = await listCircleMedia("circle-1", "tok", "file");
    expect(media[0].title).toBe("Study.pdf");
    expect(mockApi.get).toHaveBeenCalledWith(
      "/api/communities/circle-1/media?kind=file",
      expect.any(Object),
    );

    mockApi.post.mockResolvedValueOnce({
      source: "supabase",
      scheduledPost: { id: UUID, scheduledFor: "2026-12-25T10:00:00Z", status: "scheduled" },
    });
    const scheduled = await scheduleCirclePost(
      "circle-1",
      { content: "Weekly synthesis", scheduledFor: "2026-12-25T10:00:00Z" },
      "tok",
      UUID,
    );
    expect(scheduled.status).toBe("scheduled");
    expect(mockApi.post).toHaveBeenCalledWith(
      "/api/communities/circle-1/scheduled-posts",
      { title: null, content: "Weekly synthesis", scheduledFor: "2026-12-25T10:00:00Z" },
      expect.objectContaining({
        headers: { Authorization: "Bearer tok", "Idempotency-Key": UUID },
      }),
    );
  });

  it("reads moderation queue, records report decisions, and runs Admin Assist preview", async () => {
    mockApi.get.mockResolvedValueOnce({
      source: "supabase",
      reports: [
        {
          id: UUID,
          targetType: "post",
          targetId: "post-1",
          reasonCode: "spam",
          details: "Unsolicited link",
          status: "open",
          createdAt: "2026-12-22T00:00:00Z",
        },
      ],
    });
    const reports = await listCircleModerationQueue("circle-1", "tok", "open");
    expect(reports[0].reasonCode).toBe("spam");

    mockApi.post.mockResolvedValueOnce({ source: "supabase", reportId: UUID, decision: "dismissed" });
    const decision = await decideCircleReport(
      "circle-1",
      UUID,
      { decision: "dismissed", decisionNote: "Reviewed" },
      "tok",
      UUID,
    );
    expect(decision).toBe("dismissed");

    mockApi.post.mockResolvedValueOnce({
      source: "policy_evaluator_v1",
      communityId: "circle-1",
      outcome: "review_only",
      matches: [
        {
          ruleId: "r1",
          ruleName: "Links",
          ruleKind: "max_links",
          actionMode: "review_only",
          reason: "3 links",
          policyVersion: 1,
        },
      ],
    });
    const evaluation = await evaluateCircleAdminAssistPreview(
      "circle-1",
      {
        rules: [
          {
            id: "r1",
            ruleName: "Links",
            ruleKind: "max_links",
            actionMode: "review_only",
            enabled: true,
            version: 1,
            threshold: { maxLinks: 1 },
          },
        ],
        content: "https://a.example https://b.example https://c.example",
        accountAgeDays: 5,
        profileComplete: true,
        recentActionsInWindow: 1,
      },
      "tok",
    );
    expect(evaluation.outcome).toBe("review_only");
    expect(evaluation.matches).toHaveLength(1);
  });

  it("creates 50-member sub-channels, searches inside a Circle, and evaluates earned badges", async () => {
    mockApi.post.mockResolvedValueOnce({ source: "supabase", channelId: UUID, maxParticipants: 50 });
    const channel = await createCircleChatChannel(
      "circle-1",
      { slug: "study-room", title: "Study Room" },
      "tok",
      UUID,
    );
    expect(channel.maxParticipants).toBe(50);

    mockApi.get.mockResolvedValueOnce({
      source: "supabase",
      communityId: "circle-1",
      results: [
        { id: "post-9", kind: "post", title: "Notes", snippet: "Protocol", createdAt: "2026-12-22T00:00:00Z" },
      ],
    });
    const results = await searchCircleContent("circle-1", "Protocol", "tok");
    expect(results[0].id).toBe("post-9");

    mockApi.post.mockResolvedValueOnce({
      source: "supabase",
      communityId: "circle-1",
      badgeKey: "rising_contributor",
      awarded: false,
    });
    const badge = await evaluateCircleBadge("circle-1", "rising_contributor", "tok");
    expect(badge.awarded).toBe(false);
  });

  it("rejects empty auth tokens and non-UUID idempotency keys before making network calls", async () => {
    await expect(listCircleMedia("circle-1", "")).rejects.toThrow("Sign in before reading Circle files.");
    await expect(
      scheduleCirclePost(
        "circle-1",
        { content: "Test", scheduledFor: "2026-12-25T10:00:00Z" },
        "tok",
        "not-a-uuid",
      ),
    ).rejects.toThrow("Circle request ID must be a UUID.");
    expect(mockApi.get).not.toHaveBeenCalled();
    expect(mockApi.post).not.toHaveBeenCalled();
  });
});
