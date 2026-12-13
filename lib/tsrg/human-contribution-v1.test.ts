import { describe, expect, it } from "vitest";
import {
  HUMAN_CONTRIBUTION_EXPERIMENTAL_WEIGHTS,
  scoreHumanContributionCandidate,
  scoreHumanContributionCandidates,
  type HumanContributionCandidate,
  type HumanContributionProfile,
  type IndependentlyReviewedQuality,
  type TopicCapabilityEvidence,
} from "./human-contribution-v1";

const reviewedQuality = (score = 0.8): IndependentlyReviewedQuality => ({
  score,
  provenance: "blinded_usefulness_review",
  reviewCount: 2,
});

const capabilityEvidence = (score = 0.65): TopicCapabilityEvidence => ({
  score,
  source: "verified_task_outcome",
  evidenceCount: 3,
});

const candidate = (
  id: string,
  overrides: Partial<HumanContributionCandidate> = {},
): HumanContributionCandidate => ({
  id,
  topicId: "engineering",
  intent: "problem_solving",
  difficulty: 0.7,
  signals: {
    quality: reviewedQuality(),
    freshness: 0.7,
    unresolvedNeed: 0.9,
    novelty: 0.6,
    socialRelevance: 0.5,
  },
  ...overrides,
});

const profile: HumanContributionProfile = {
  personalizationEnabled: true,
  topicInterest: { engineering: 0.9 },
  topicCapability: { engineering: capabilityEvidence() },
  intentAffinity: { problem_solving: 0.95, accuracy: 0.4 },
  userSelectedChallengePreference: 0.7,
};

describe("offline human-contribution matching", () => {
  it("separates topic interest from task-evidence-backed capability", () => {
    const result = scoreHumanContributionCandidate(candidate("question"), profile);
    expect(result.components.topicInterest).toBe(0.9);
    expect(result.components.topicCapability).toBe(0.65);
  });

  it("keeps capability and challenge fit neutral for a cold-start user without task evidence", () => {
    const coldStart: HumanContributionProfile = {
      personalizationEnabled: true,
      topicInterest: { engineering: 0.8 },
      userSelectedChallengePreference: 1,
    };
    const results = [
      scoreHumanContributionCandidate(candidate("new-easy", { difficulty: 0 }), coldStart),
      scoreHumanContributionCandidate(candidate("new-medium", { difficulty: 0.5 }), coldStart),
      scoreHumanContributionCandidate(candidate("new-hard", { difficulty: 1 }), coldStart),
    ];
    for (const result of results) {
      expect(result.components.topicCapability).toBe(0.5);
      expect(result.components.challengeFit).toBe(0.5);
    }
  });

  it("rejects popularity or self-assertion as capability evidence", () => {
    const invalidProfile = {
      ...profile,
      topicCapability: {
        engineering: {
          score: 1,
          source: "reaction_popularity",
          evidenceCount: 1000,
        },
      },
    } as unknown as HumanContributionProfile;
    expect(() => scoreHumanContributionCandidate(candidate("invalid-capability"), invalidProfile))
      .toThrow(RangeError);
  });

  it("prefers a post aligned with task capability and explicit challenge preference", () => {
    const suitable = candidate("suitable", { difficulty: 0.875 });
    const tooEasy = candidate("too-easy", { difficulty: 0.05 });
    const suitableScore = scoreHumanContributionCandidate(suitable, profile).score;
    const tooEasyScore = scoreHumanContributionCandidate(tooEasy, profile).score;
    expect(suitableScore).toBeGreaterThan(tooEasyScore);
  });

  it("uses a session goal selected by the user ahead of long-term intent affinity", () => {
    const result = scoreHumanContributionCandidate(candidate("accuracy-question", {
      intent: "accuracy",
    }), {
      ...profile,
      intentAffinity: { accuracy: 0, problem_solving: 1 },
    }, { sessionGoal: "accuracy" });
    expect(result.components.intentFit).toBe(1);
  });

  it("uses explicit user-selected routine fit only when personalization is enabled", () => {
    const withRoutine = scoreHumanContributionCandidate(candidate("routine"), profile, {
      userSelectedRoutineFit: 0.95,
    });
    const withoutRoutine = scoreHumanContributionCandidate(candidate("no-routine"), profile);
    const optedOut = scoreHumanContributionCandidate(candidate("opted-out"), {
      ...profile,
      personalizationEnabled: false,
    }, { userSelectedRoutineFit: 0.95 });

    expect(withRoutine.components.routineFit).toBe(0.95);
    expect(withoutRoutine.components.routineFit).toBe(0.5);
    expect(optedOut.components.routineFit).toBe(0.5);
  });

  it("does not read stored personalization maps or preferences when opted out", () => {
    const optedOut = {
      personalizationEnabled: false,
      get topicInterest() { throw new Error("must not read interest"); },
      get topicCapability() { throw new Error("must not read capability"); },
      get intentAffinity() { throw new Error("must not read intent affinity"); },
      get userSelectedChallengePreference() { throw new Error("must not read challenge preference"); },
    } as unknown as HumanContributionProfile;

    const result = scoreHumanContributionCandidate(candidate("private"), optedOut);
    expect(result.components.topicInterest).toBe(0.5);
    expect(result.components.topicCapability).toBe(0.5);
    expect(result.components.challengeFit).toBe(0.5);
    expect(result.components.routineFit).toBe(0.5);
  });

  it("does not read a stored routine preference after personalization is disabled", () => {
    const optedOutContext = {
      get userSelectedRoutineFit() {
        throw new Error("must not read routine preference");
      },
    } as never;
    const result = scoreHumanContributionCandidate(candidate("routine-opted-out"), {
      ...profile,
      personalizationEnabled: false,
    }, optedOutContext);
    expect(result.components.routineFit).toBe(0.5);
  });

  it("keeps reviewed quality and unresolved need as independent signals", () => {
    const highQuality = candidate("quality", {
      signals: {
        quality: reviewedQuality(1),
        freshness: 0.5,
        unresolvedNeed: 0.2,
        novelty: 0.5,
        socialRelevance: 0.5,
      },
    });
    const highNeed = candidate("need", {
      signals: {
        quality: reviewedQuality(0.2),
        freshness: 0.5,
        unresolvedNeed: 1,
        novelty: 0.5,
        socialRelevance: 0.5,
      },
    });
    const first = scoreHumanContributionCandidate(highQuality, profile);
    const second = scoreHumanContributionCandidate(highNeed, profile);
    expect(first.components.quality).toBe(1);
    expect(second.components.unresolvedNeed).toBe(1);
    expect(first.score).not.toBe(second.score);
  });

  it("rejects unreviewed popularity scores and invalid evidence counts", () => {
    const invalidQuality = candidate("unreviewed-quality", {
      signals: {
        ...candidate("template").signals,
        quality: {
          score: 1,
          provenance: "vote_average",
          reviewCount: 10000,
        },
      },
    } as never);
    expect(() => scoreHumanContributionCandidate(invalidQuality, profile)).toThrow(RangeError);

    const zeroReviews = candidate("zero-reviews", {
      signals: {
        ...candidate("template").signals,
        quality: { ...reviewedQuality(), reviewCount: 0 },
      },
    });
    expect(() => scoreHumanContributionCandidate(zeroReviews, profile)).toThrow(RangeError);

    const zeroCapabilityEvidence = {
      ...profile,
      topicCapability: {
        engineering: { ...capabilityEvidence(), evidenceCount: 0 },
      },
    };
    expect(() => scoreHumanContributionCandidate(candidate("zero-capability"), zeroCapabilityEvidence))
      .toThrow(RangeError);
  });

  it("scores multiple candidates without sorting or mutating the supplied order", () => {
    const input = [
      candidate("second", { difficulty: 0.2 }),
      candidate("first", { difficulty: 0.8 }),
    ];
    const before = structuredClone(input);
    const results = scoreHumanContributionCandidates(input, profile);
    expect(results.map(row => row.candidateId)).toEqual(["second", "first"]);
    expect(input).toEqual(before);
  });

  it("rejects malformed signals, out-of-range profile values and duplicate IDs", () => {
    expect(() => scoreHumanContributionCandidate(candidate("bad", {
      difficulty: 1.1,
    }), profile)).toThrow(RangeError);
    expect(() => scoreHumanContributionCandidate(candidate("bad", {
      signals: { ...candidate("template").signals, quality: { ...reviewedQuality(), score: Number.NaN } },
    }), profile)).toThrow(RangeError);
    expect(() => scoreHumanContributionCandidate(candidate("bad"), {
      ...profile,
      topicInterest: { engineering: 2 },
    })).toThrow(RangeError);
    expect(() => scoreHumanContributionCandidate(candidate("bad"), {
      ...profile,
      topicInterest: [] as unknown as Record<string, number>,
    })).toThrow(RangeError);
    expect(() => scoreHumanContributionCandidate(candidate("bad"), profile, null as never))
      .toThrow(RangeError);
    expect(() => scoreHumanContributionCandidates(
      [candidate("duplicate"), candidate("duplicate")],
      profile,
    )).toThrow(RangeError);
  });

  it("keeps the comparison weights normalized", () => {
    const total = Object.values(HUMAN_CONTRIBUTION_EXPERIMENTAL_WEIGHTS)
      .reduce((sum, value) => sum + value, 0);
    expect(total).toBeCloseTo(1, 12);
  });
});
