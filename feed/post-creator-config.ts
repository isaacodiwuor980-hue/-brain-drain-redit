/**
 * Pure configuration and types extracted from `feed/PostCreator.tsx` to keep
 * the composer component focused on state and rendering.
 */
export interface DepositFieldDef {
  key: string;
  label: string;
  placeholder: string;
}

export interface CommunityOption {
  id: string;
  name: string;
}

export interface QuestionTarget {
  id: string;
  title: string;
  details?: string;
  authorName?: string;
  authorAvatar?: string;
  communityId?: string;
  communityName?: string;
  createdAt?: number;
  answerCount?: number;
}

export const DEPOSIT_TYPE_FIELDS: Record<string, DepositFieldDef[]> = {
  procedure: [
    { key: "steps", label: "Steps", placeholder: "Ordered steps to reproduce / execute" },
    { key: "prerequisites", label: "Prerequisites", placeholder: "What must be true first" },
    { key: "owner", label: "Owner", placeholder: "Who runs this procedure" },
  ],
  decision: [
    { key: "rationale", label: "Rationale", placeholder: "Why this decision was made" },
    { key: "alternatives", label: "Alternatives", placeholder: "Options considered" },
    { key: "decidedOn", label: "Decided On", placeholder: "Date or version" },
  ],
  evidence: [
    { key: "source", label: "Source", placeholder: "Where this evidence comes from" },
    { key: "confidence", label: "Confidence", placeholder: "e.g. high / medium / low" },
    { key: "method", label: "Method", placeholder: "How it was gathered" },
  ],
  case: [
    { key: "context", label: "Context", placeholder: "Situation background" },
    { key: "outcome", label: "Outcome", placeholder: "What happened" },
    { key: "lessonsLearned", label: "Lessons Learned", placeholder: "Takeaways" },
  ],
  question: [
    { key: "openQuestion", label: "Open Question", placeholder: "The unresolved question" },
    { key: "hypotheses", label: "Hypotheses", placeholder: "Candidate explanations" },
  ],
  synthesis: [
    { key: "synthesizedFrom", label: "Synthesized From", placeholder: "Deposit IDs or sources combined" },
    { key: "contradictions", label: "Contradictions", placeholder: "Points of disagreement to resolve" },
  ],
};

// Default community questions inspired by Quora and Reddit communities.
export function buildDefaultCommunityQuestions(now = Date.now()): QuestionTarget[] {
  return [
    {
      id: "q-react-state",
      title: "How do you structure complex state transitions in large-scale React apps without over-engineering?",
      details: "Looking for practical mental models on when to use reducer patterns, directed graphs, vs standard local hooks.",
      authorName: "Alex Rivera",
      communityName: "React / Frontend",
      createdAt: now - 7_200_000,
      answerCount: 4,
    },
    {
      id: "q-diag-tree",
      title: "What is the best mental model for distinguishing between correlation and causation in complex diagnostic trees?",
      details: "In diagnostic scenarios where multiple symptoms co-occur with confounding factors, how do you verify causal pathways?",
      authorName: "Dr. Sarah Chen",
      communityName: "Medical Diagnosis",
      createdAt: now - 14_400_000,
      answerCount: 2,
    },
    {
      id: "q-ai-safety",
      title: "What are the most common failure modes when deploying multi-agent decision systems into production?",
      details: "Focusing on feedback loops, reward hacking, and cascading failure containment strategies.",
      authorName: "Elena Rostova",
      communityName: "AI Safety",
      createdAt: now - 28_800_000,
      answerCount: 6,
    },
    {
      id: "q-philosophy-eval",
      title: "If a decision brain encodes heuristics from multiple experts with conflicting approaches, how should tie-breaking be modeled?",
      details: "Comparing Bayesian updating, weighted epistemic confidence scores, and minimax regret models.",
      authorName: "Marcus Vance",
      communityName: "Philosophy",
      createdAt: now - 43_200_000,
      answerCount: 1,
    },
    {
      id: "q-game-branching",
      title: "How do narrative game designers prevent combinatorial explosion in deeply branching choice graphs?",
      details: "Techniques for converging nodes, state tracking flags, and emotional illusion of choice without infinite work.",
      authorName: "Kai Takahashi",
      communityName: "Game Dev",
      createdAt: now - 86_400_000,
      answerCount: 3,
    },
  ];
}
