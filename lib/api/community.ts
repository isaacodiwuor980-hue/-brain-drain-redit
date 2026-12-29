/**
 * lib/api/community.ts — API client functions for the community rebuild
 * feature (Task A P3): OTP auth, onboarding, personality, experts, mentors,
 * recall. Wraps lib/api-client.ts.
 */
import { ApiError, api, type RequestOptions } from "@/lib/api-client";
import { getAuthToken } from "@/lib/auth-token";
import { markOnboardingCompleted, markOnboardingStarted, readOnboardingMetrics } from "@/lib/onboarding-metrics";

/**
 * ROOT-CAUSE FIX (B1): every community endpoint is `requireAuth` server-side
 * (onboarding.ts, personality.ts, experts.ts, mentors.ts, recall.ts), but this
 * module previously sent no Authorization header — so EVERY call, including
 * from fully signed-in users, returned 401 and dead-ended onboarding with
 * "Please sign in to continue."
 *
 * The bearer token comes from the active Supabase Auth session and is
 * attached only to these protected community endpoints. Guests have no
 * session, so getAuthToken() returns null without importing a second identity
 * provider or inventing an account mapping.
 */
async function withAuth(options?: RequestOptions): Promise<RequestOptions> {
  const token = await getAuthToken();
  if (!token) return options ?? {};
  return {
    ...options,
    headers: { ...(options?.headers ?? {}), Authorization: `Bearer ${token}` },
  };
}

/** `api`, but every request carries the signed-in user's Supabase Auth access token. */
const authedApi = {
  get: <T>(path: string, options?: RequestOptions) =>
    withAuth(options).then((o) => api.get<T>(path, o)),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    withAuth(options).then((o) => api.post<T>(path, body, o)),
  request: <T>(path: string, options?: RequestOptions) =>
    withAuth(options).then((o) => api.request<T>(path, o)),
};

// ===========================================================================
// Real Human Coordination — explicit Brain access grants
// ===========================================================================

export type BrainAccessPermission = "view" | "comment" | "contribute" | "review";

export interface BrainAccessGrant {
  id: string;
  brainId: string;
  expertId: string;
  displayName?: string;
  expertise?: string;
  permission: BrainAccessPermission;
  status: "active" | "revoked";
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string | null;
}

export interface SharedBrainSummary {
  brain: {
    id: string;
    authorId: string | null;
    title: string;
    category: string;
    description: string;
    createdAt: string;
  };
  grant: {
    id: string;
    expertId: string;
    permission: BrainAccessPermission;
    expiresAt: string | null;
  };
}

export interface CollaboratorBrainDetail {
  brain: {
    id: string;
    author_id: string | null;
    title: string;
    category: string;
    description: string;
    root_node_id: string | null;
    is_public: boolean;
    is_favorite: boolean;
    repo_status: string | null;
    active_branch: string | null;
    created_at: string;
  };
  nodes: Array<{
    id: string;
    brain_id: string;
    node_type: "question" | "outcome";
    question_text?: string;
    result_text?: string;
    next_steps?: string;
    if_true_node_id: string | null;
    if_false_node_id: string | null;
    attachments: unknown[];
  }>;
  access: {
    permission: BrainAccessPermission;
    grant_id: string;
    expert_id: string;
    expires_at: string | null;
  };
  source: "supabase";
}

export interface BrainCollaborativeSnapshot {
  brain: {
    id: string;
    title: string;
    category: string;
    description: string;
    root_node_id: string | null;
  };
  nodes: Array<Record<string, unknown>>;
}

export interface BrainCollaborationBranch {
  id: string;
  brainId: string;
  name: string;
  isMain: boolean;
  state: "active" | "merged" | "closed";
  createdBy: string;
  baseCommitId: string | null;
  headCommitId: string | null;
}

export interface BrainCollaborationCommit {
  id: string;
  parentCommitId: string | null;
  authorId: string | null;
  committedBy: string | null;
  message: string;
  createdAt: string;
  snapshot: BrainCollaborativeSnapshot;
}

export interface BrainChangeRequest {
  id: string;
  brainId: string;
  title: string;
  description: string;
  status: "open" | "changes_requested" | "rejected" | "merged" | "closed" | "conflicted";
  sourceBranchId: string;
  sourceBranchName: string;
  targetBranchId: string;
  sourceCommitId: string;
  baseTargetCommitId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}

export interface BrainChangeRequestDetail {
  request: BrainChangeRequest;
  baseSnapshot: BrainCollaborativeSnapshot | null;
  proposedSnapshot: BrainCollaborativeSnapshot;
  comments: Array<{
    id: string;
    authorId: string | null;
    nodeId: string | null;
    body: string;
    createdAt: string;
    resolvedAt: string | null;
  }>;
}

function collaborationConflict<T extends { status: string }>(error: unknown): T | null {
  if (!(error instanceof ApiError) || error.status !== 409 || !error.body || typeof error.body !== "object") {
    return null;
  }
  const body = error.body as Record<string, unknown>;
  return typeof body.status === "string" ? body as T : null;
}

export const brainCollaborationApi = {
  /** Brains deliberately shared with the signed-in collaborator. */
  listShared: () =>
    authedApi.get<{ brains: SharedBrainSummary[]; source: "supabase" }>("/api/brains/shared", { cache: "no-store" }),

  /** Read only a Brain for which this account has an active collaboration grant. */
  getSharedBrain: (brainId: string) =>
    authedApi.get<CollaboratorBrainDetail>(`/api/brains/${encodeURIComponent(brainId)}/collaboration`, { cache: "no-store" }),

  /** Owner-only list of the selected Brain's grants. */
  listGrants: (brainId: string) =>
    authedApi.get<{ grants: BrainAccessGrant[] }>(
      `/api/brains/${encodeURIComponent(brainId)}/access-grants`,
      { cache: "no-store" },
    ),

  /** Owner explicitly grants one collaborator a scoped permission. */
  grant: (brainId: string, input: {
    expertId: string;
    permission: BrainAccessPermission;
    expiresAt?: string;
    operationId: string;
  }) =>
    authedApi.post<{ grant: BrainAccessGrant; replayed: boolean }>(
      `/api/brains/${encodeURIComponent(brainId)}/access-grants`,
      input,
    ),

  /** Owner revokes one grant; future server reads and writes must be denied. */
  revoke: (brainId: string, grantId: string, operationId: string) =>
    authedApi.request<{ grantId: string; status: "revoked"; replayed: boolean }>(
      `/api/brains/${encodeURIComponent(brainId)}/access-grants/${encodeURIComponent(grantId)}`,
      { method: "DELETE", json: { operationId } },
    ),

  initRepository: (brainId: string, operationId: string) =>
    authedApi.post<{ branchId: string; commitId: string; replayed: boolean }>(
      `/api/brains/${encodeURIComponent(brainId)}/repository/init`, { operationId },
    ),

  syncMainSnapshot: (brainId: string, operationId: string) =>
    authedApi.post<{
      status: "updated" | "unchanged";
      brainId: string;
      branchId: string;
      commitId: string;
      previousCommitId?: string;
      conflictedRequests: number;
      replayed: boolean;
    }>(
      `/api/brains/${encodeURIComponent(brainId)}/repository/sync-main`, { operationId },
    ),

  listBranches: (brainId: string) =>
    authedApi.get<{ branches: BrainCollaborationBranch[] }>(
      `/api/brains/${encodeURIComponent(brainId)}/branches`,
      { cache: "no-store" },
    ),

  createBranch: (brainId: string, name: string, operationId: string) =>
    authedApi.post<{ branchId: string; brainId: string; name: string; baseCommitId: string; headCommitId: string; replayed: boolean }>(
      `/api/brains/${encodeURIComponent(brainId)}/branches`, { name, operationId },
    ),

  readBranch: (brainId: string, branchId: string) =>
    authedApi.get<{ branch: BrainCollaborationBranch; commit: BrainCollaborationCommit }>(
      `/api/brains/${encodeURIComponent(brainId)}/branches/${encodeURIComponent(branchId)}`, { cache: "no-store" },
    ),

  appendCommit: async (brainId: string, branchId: string, input: {
    expectedHeadCommitId: string;
    message: string;
    snapshot: BrainCollaborativeSnapshot;
    operationId: string;
  }) => {
    type Result =
      | { status: "committed"; branchId: string; commitId: string; replayed: boolean }
      | { status: "conflict"; expectedHeadCommitId: string; currentHeadCommitId: string };
    try {
      return await authedApi.post<Result>(
        `/api/brains/${encodeURIComponent(brainId)}/branches/${encodeURIComponent(branchId)}/commits`, input,
      );
    } catch (error) {
      const conflict = collaborationConflict<Extract<Result, { status: "conflict" }>>(error);
      if (conflict) return conflict;
      throw error;
    }
  },

  listChangeRequests: (brainId: string) =>
    authedApi.get<{ changeRequests: BrainChangeRequest[] }>(
      `/api/brains/${encodeURIComponent(brainId)}/change-requests`, { cache: "no-store" },
    ),

  openChangeRequest: (brainId: string, input: {
    branchId: string;
    title: string;
    description?: string;
    operationId: string;
  }) =>
    authedApi.post<{ changeRequestId: string; status: "open"; sourceCommitId: string; baseTargetCommitId: string; replayed: boolean }>(
      `/api/brains/${encodeURIComponent(brainId)}/change-requests`, input,
    ),

  resubmitChangeRequest: async (changeRequestId: string, input: {
    title: string;
    description?: string;
    operationId: string;
  }) => {
    type Result =
      | { status: "open"; changeRequestId: string; sourceCommitId: string; baseTargetCommitId: string; replayed: boolean }
      | { status: "conflicted"; changeRequestId: string; expectedTargetCommitId: string; currentTargetCommitId: string; replayed: boolean };
    try {
      return await authedApi.post<Result>(
        `/api/change-requests/${encodeURIComponent(changeRequestId)}/resubmit`,
        input,
      );
    } catch (error) {
      const conflict = collaborationConflict<Extract<Result, { status: "conflicted" }>>(error);
      if (conflict) return conflict;
      throw error;
    }
  },

  getChangeRequest: (changeRequestId: string) =>
    authedApi.get<BrainChangeRequestDetail>(
      `/api/change-requests/${encodeURIComponent(changeRequestId)}`, { cache: "no-store" },
    ),

  addReviewComment: (changeRequestId: string, input: {
    nodeId?: string;
    body: string;
    operationId: string;
  }) =>
    authedApi.post<{ commentId: string; changeRequestId: string; replayed: boolean }>(
      `/api/change-requests/${encodeURIComponent(changeRequestId)}/comments`, input,
    ),

  reviewChangeRequest: (changeRequestId: string, decision: "changes_requested" | "rejected", operationId: string) =>
    authedApi.post<{ changeRequestId: string; status: "changes_requested" | "rejected"; replayed: boolean }>(
      `/api/change-requests/${encodeURIComponent(changeRequestId)}/review`, { decision, operationId },
    ),

  mergeChangeRequest: async (changeRequestId: string, operationId: string) => {
    type Result =
      | { status: "merged"; changeRequestId: string; commitId: string; replayed: boolean }
      | { status: "conflicted"; changeRequestId: string; expectedTargetCommitId: string; currentTargetCommitId: string; replayed: boolean };
    try {
      return await authedApi.post<Result>(
        `/api/change-requests/${encodeURIComponent(changeRequestId)}/merge`, { operationId },
      );
    } catch (error) {
      const conflict = collaborationConflict<Extract<Result, { status: "conflicted" }>>(error);
      if (conflict) return conflict;
      throw error;
    }
  },
};

// ===========================================================================
// Onboarding
// ===========================================================================

export type OnboardingStep = "profile" | "interests" | "personality" | "experts" | "done";

export interface OnboardingState {
  currentStep: OnboardingStep;
  profileCompletedAt: string | null;
  interestsCompletedAt: string | null;
  personalityCompletedAt: string | null;
  expertsCompletedAt: string | null;
  completedAt: string | null;
  scratch: Record<string, unknown>;
  revision: number;
}

export const onboardingApi = {
  get: () => authedApi.get<OnboardingState>("/api/onboarding", { cache: "no-store" }),

  start: () =>
    authedApi
      .post<{ ok: boolean; currentStep: OnboardingStep; existed: boolean; revision: number }>(
        "/api/onboarding/start",
      )
      .then((state) => {
        // E6: local-only value-moment measurement (labelled local, never sent).
        markOnboardingStarted();
        return state;
      }),

  advance: (step: OnboardingStep, expectedRevision: number, operationId: string, scratch: Record<string, unknown> = {}) =>
    authedApi
      .request<{ ok: boolean; replayed: boolean; currentStep: OnboardingStep; revision: number; completedAt?: string | null }>(
        `/api/onboarding/step/${step}`,
        { method: "PATCH", json: { expectedRevision, operationId, scratch } },
      )
      .then((state) => {
        if (state.completedAt && readOnboardingMetrics().completions === 0) markOnboardingCompleted();
        return state;
      }),
};

// ===========================================================================
// Personality (BFI-10)
// ===========================================================================

export interface Bfi10Responses {
  e1: number; e2r: number;
  a1: number; a2r: number;
  c1: number; c2r: number;
  n1: number; n2r: number;
  o1: number; o2r: number;
}

export interface PersonalityScores {
  extraversion: string;
  agreeableness: string;
  conscientiousness: string;
  neuroticism: string;
  openness: string;
}

export interface PersonalityResult {
  id: string;
  extraversion: number;
  agreeableness: number;
  conscientiousness: number;
  neuroticism: number;
  openness: number;
  testVersion: string;
  createdAt: string;
}

export const personalityApi = {
  submit: (responses: Bfi10Responses) =>
    authedApi.post<{ ok: boolean; scores: PersonalityScores; testVersion: string }>(
      "/api/personality/submit",
      { responses },
    ),

  get: () => authedApi.get<PersonalityResult | null>("/api/personality", { cache: "no-store" }),
};

// ===========================================================================
// Experts
// ===========================================================================

export type ExpertCredentialStatus = "draft" | "pending_review" | "verified" | "rejected";

export interface ExpertApplicationInput {
  displayName: string;
  avatarUrl?: string;
  bio?: string;
  expertise: string;
  expertiseTags?: string[];
  credentials: {
    orcid?: string;
    licenseState?: string;
    licenseNumber?: string;
    institution?: string;
    title?: string;
  };
}

export interface ExpertPublic {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string;
  expertise: string;
  expertiseTags: string[];
  verifiedAt: string | null;
  createdAt: string;
}

export interface ExpertSelf extends ExpertPublic {
  credentialStatus: ExpertCredentialStatus;
  credentials: Record<string, unknown>;
  isPublic: boolean;
  reviewedAt: string | null;
  reviewNotes: string | null;
  updatedAt: string;
}

export const expertsApi = {
  submit: (input: ExpertApplicationInput) =>
    authedApi.post<{ ok: boolean; existing: boolean; id: string; status: ExpertCredentialStatus }>("/api/experts", input),

  list: (expertise?: string) =>
    authedApi.get<{ experts: ExpertPublic[] }>(
      `/api/experts${expertise ? `?expertise=${encodeURIComponent(expertise)}` : ""}`,
    ),

  me: () => authedApi.get<ExpertSelf | null>("/api/experts/me", { cache: "no-store" }),

  submitForReview: (id: string) =>
    authedApi.post<{ ok: boolean; status: "pending_review" }>(`/api/experts/${encodeURIComponent(id)}/submit`),

  adminReview: (id: string, decision: "verified" | "rejected", notes?: string, approvedTags?: string[]) =>
    authedApi.post<{ ok: boolean; status: "verified" | "rejected" }>(
      `/api/experts/${encodeURIComponent(id)}/verify`,
      { decision, notes, approvedTags },
    ),
};

// ===========================================================================
// Mentors
// ===========================================================================

export type MentorshipStatus =
  | "requested" | "accepted" | "active" | "completed" | "declined" | "cancelled";

export interface Mentorship {
  id: string;
  expertId: string;
  mentorUserId: string;
  menteeUserId: string;
  topicId: string | null;
  status: MentorshipStatus;
  goal: string | null;
  startedAt: string | null;
  endsAt: string | null;
  completedAt: string | null;
  completionNotes: string | null;
  createdAt: string;
  revision: number;
  replayed: boolean;
}

export interface MentorshipRequestInput {
  expertId: string;
  operationId: string;
  topicId?: string;
  goal?: string;
  endsAt?: string;
}

export interface MentorshipTransitionInput {
  expectedRevision: number;
  operationId: string;
  notes?: string;
}

export interface MentorshipMutationResponse {
  ok: boolean;
  mentorship: Mentorship;
}

export const mentorsApi = {
  request: (input: MentorshipRequestInput) =>
    authedApi.post<MentorshipMutationResponse>("/api/mentors", input),

  myMentee: () =>
    authedApi.get<{ mentorships: Mentorship[] }>("/api/mentors/me/mentee", { cache: "no-store" }),

  myMentor: () =>
    authedApi.get<{ mentorships: Mentorship[] }>("/api/mentors/me/mentor", { cache: "no-store" }),

  accept: (id: string, input: MentorshipTransitionInput) =>
    authedApi.post<MentorshipMutationResponse>(`/api/mentors/${encodeURIComponent(id)}/accept`, input),

  start: (id: string, input: MentorshipTransitionInput) =>
    authedApi.post<MentorshipMutationResponse>(`/api/mentors/${encodeURIComponent(id)}/start`, input),

  complete: (id: string, input: MentorshipTransitionInput) =>
    authedApi.post<MentorshipMutationResponse>(`/api/mentors/${encodeURIComponent(id)}/complete`, input),

  decline: (id: string, input: MentorshipTransitionInput) =>
    authedApi.post<MentorshipMutationResponse>(`/api/mentors/${encodeURIComponent(id)}/decline`, input),

  cancel: (id: string, input: MentorshipTransitionInput) =>
    authedApi.post<MentorshipMutationResponse>(`/api/mentors/${encodeURIComponent(id)}/cancel`, input),
};

// ===========================================================================
// Recall (SM-2)
// ===========================================================================

export interface Sm2State {
  repetition: number;
  intervalDays: number;
  easeFactor: number;
}

export interface RecallEventInput {
  brainId?: string;
  topicId?: string;
  quality: number; // 0-5
  sm2StateBefore?: Partial<Sm2State>;
}

export interface RecallRecordResponse {
  ok: boolean;
  sm2State: Sm2State;
  nextRecallAt: string;
}

export interface RecallDueItem {
  id: string;
  brainId: string | null;
  topicId: string | null;
  nextRecallAt: string;
}

export interface RecallHistoryItem {
  id: string;
  brainId: string | null;
  topicId: string | null;
  quality: number;
  sm2State: Sm2State;
  nextRecallAt: string;
  recalledAt: string;
}

export const recallApi = {
  record: (input: RecallEventInput) =>
    authedApi.post<RecallRecordResponse>("/api/recall", input),

  due: (limit = 20) =>
    authedApi.get<{ due: RecallDueItem[] }>(`/api/recall/due?limit=${limit}`),

  history: (limit = 50) =>
    authedApi.get<{ history: RecallHistoryItem[] }>(`/api/recall/history?limit=${limit}`),
};
