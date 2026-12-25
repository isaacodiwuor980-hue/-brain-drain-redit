/**
 * Domain labels earned over time from verified evidence, with trust flowing
 * from admin-verified experts (TrustRank: personalised PageRank from a trusted
 * seed set). Votes, followers and reactions are never inputs. A label describes
 * a track record on recorded evidence, not that any statement is true.
 */
export interface EvidenceEvent {
  userId: string;
  domain: string;
  type: "prediction_resolved" | "task_solution_verified" | "claim_resolution" | "correction_accepted";
  method: "automated_rubric" | "human_adjudication" | "artifact_verified" | "external_outcome";
  verifiedBy: string | null;
  resolution?: "verified" | "contested_unresolved" | "debunked" | "incorrect_honest" | null;
  /** What was checked. Re-checks of one source count once; the latest wins. */
  sourceId?: string;
  probability?: number | null;
  outcome?: number | null;
  at: number;
}
export interface DomainLabel {
  domain: string;
  level: "contributor" | "expert";
  label: string;
  verifiedEvidence: number;
  /** What is still missing for "expert"; empty once earned. */
  missing: string[];
}

const DAY = 86_400_000;
export const EXPERTISE_LIMITS = {
  halfLifeMs: 365 * DAY,
  damping: 0.85,
  /** A non-seed verifier needs this fraction of an equal seed share. */
  verifierTrust: 0.1,
  contributorScore: 3,
  expertScore: 10,
  expertMonths: 3,
  expertSpanMs: 180 * DAY,
  expertVerifiers: 2,
  maxFailureRate: 0.1,
  maxBrier: 0.2,
  minPredictions: 20,
} as const;
/** Domains where a track record alone is not enough to say "expert". */
export const CREDENTIAL_DOMAINS = new Set(["medicine", "law", "finance"]);
const DOMAIN_ALIASES: Record<string, readonly string[]> = {
  medicine: [
    "medical", "health", "healthcare", "clinical", "nursing", "pharmacy", "surgery", "cardiology",
    "pediatrics", "paediatrics", "dentistry", "psychiatry", "psychology", "mental-health", "oncology", "nutrition",
  ],
  law: ["legal", "lawyer"],
  finance: ["financial", "investing", "investment", "tax", "taxation"],
};
const DOMAIN_BY_ALIAS = new Map(Object.entries(DOMAIN_ALIASES).flatMap(([d, list]) => list.map((a) => [a, d] as const)));

/** One spelling per field, so "medical" cannot dodge the rule for "medicine". */
export function canonicalDomain(tag: string): string {
  const key = tag.trim().toLowerCase().replace(/[\s_]+/g, "-");
  return DOMAIN_BY_ALIAS.get(key) ?? key;
}

/** null = neither for nor against (unresolved or honest mistake). */
function polarity(e: EvidenceEvent): boolean | null {
  if (e.type === "prediction_resolved") {
    return e.probability == null || e.outcome == null ? null : (e.probability - e.outcome) ** 2 < 0.25;
  }
  if (e.type === "claim_resolution") {
    return e.resolution === "verified" ? true : e.resolution === "debunked" ? false : null;
  }
  return true;
}

export function trustRank(
  events: readonly EvidenceEvent[],
  seeds: ReadonlySet<string>,
  iterations = 30,
): Map<string, number> {
  if (!seeds.size) return new Map();
  const edges = new Map<string, Map<string, number>>();
  for (const e of events) {
    if (!e.verifiedBy || e.verifiedBy === e.userId || polarity(e) !== true) continue;
    const out = edges.get(e.verifiedBy) ?? new Map<string, number>();
    out.set(e.userId, Math.min(5, (out.get(e.userId) ?? 0) + 1));
    edges.set(e.verifiedBy, out);
  }
  const base = 1 / seeds.size;
  let trust = new Map([...seeds].map((s) => [s, base]));
  for (let i = 0; i < iterations; i++) {
    const next = new Map([...seeds].map((s) => [s, (1 - EXPERTISE_LIMITS.damping) * base]));
    let dangling = 0;
    for (const [node, value] of trust) {
      const out = edges.get(node);
      if (!out) { dangling += value; continue; }
      const total = [...out.values()].reduce((a, b) => a + b, 0);
      for (const [target, weight] of out) {
        next.set(target, (next.get(target) ?? 0) + EXPERTISE_LIMITS.damping * value * (weight / total));
      }
    }
    for (const s of seeds) next.set(s, next.get(s)! + EXPERTISE_LIMITS.damping * dangling * base);
    trust = next;
  }
  return trust;
}

/** `events` must be the whole evidence graph for one domain; `seeds` its verified experts. */
export function domainLabel(
  userId: string,
  domain: string,
  events: readonly EvidenceEvent[],
  seeds: ReadonlySet<string>,
  now: number,
): DomainLabel | null {
  const L = EXPERTISE_LIMITS;
  const latest = new Map<string, EvidenceEvent>();
  events.forEach((e, i) => {
    if (canonicalDomain(e.domain) !== domain || e.at > now) return;
    const key = e.sourceId ? `${e.userId}\n${e.type}\n${e.sourceId}` : String(i);
    const seen = latest.get(key);
    if (!seen || e.at >= seen.at) latest.set(key, e);
  });
  const scoped = [...latest.values()];
  const trust = trustRank(scoped, seeds);
  const threshold = seeds.size ? L.verifierTrust / seeds.size : Infinity;
  const counted = scoped.filter((e) => {
    if (e.userId !== userId || e.verifiedBy === userId) return false;
    if (e.method !== "human_adjudication") return true;
    return e.verifiedBy !== null && (seeds.has(e.verifiedBy) || (trust.get(e.verifiedBy) ?? 0) >= threshold);
  });

  let score = 0;
  let positives = 0;
  let failures = 0;
  const times: number[] = [];
  const verifiers = new Set<string>();
  const briers: number[] = [];
  for (const e of counted) {
    if (e.type === "prediction_resolved" && e.probability != null && e.outcome != null) {
      briers.push((e.probability - e.outcome) ** 2);
    }
    const good = polarity(e);
    if (good === null) continue;
    const decay = 2 ** (-(now - e.at) / L.halfLifeMs);
    if (good) {
      positives++;
      score += decay;
      times.push(e.at);
      verifiers.add(e.verifiedBy ?? e.method);
    } else {
      failures++;
      score -= 2 * decay;
    }
  }
  const failureRate = positives + failures ? failures / (positives + failures) : 0;
  // One non-expert account vouching alone is not enough, however trusted.
  const corroborated =
    verifiers.size >= 2 || [...verifiers].some((v) => seeds.has(v)) || counted.some((e) => e.method !== "human_adjudication");
  if (score < L.contributorScore || failureRate > 0.3 || !corroborated) return null;

  const months = new Set(times.map((t) => new Date(t).toISOString().slice(0, 7))).size;
  const span = Math.max(...times) - Math.min(...times);
  const brierOk = briers.length < L.minPredictions || briers.reduce((a, b) => a + b, 0) / briers.length <= L.maxBrier;
  const missing = [
    score < L.expertScore && "more verified work",
    months < L.expertMonths && `work in at least ${L.expertMonths} different months`,
    span < L.expertSpanMs && "a record spanning six months",
    verifiers.size < L.expertVerifiers && "a second independent verifier",
    failureRate > L.maxFailureRate && "fewer disproved claims",
    !brierOk && "more accurate predictions",
    CREDENTIAL_DOMAINS.has(domain) && !seeds.has(userId) && "a verified credential",
  ].filter((m): m is string => typeof m === "string");
  const expert = missing.length === 0;
  const name = domain.replace(/[-_.:]+/g, " ");
  return {
    domain,
    level: expert ? "expert" : "contributor",
    label: expert ? `Expert in ${name}` : `Active contributor in ${name}`,
    verifiedEvidence: positives,
    missing,
  };
}

/** Self-reported only: from the BFI-10 test the person chose to take. */
export function socialStyleLabel(extraversion: number | null | undefined): "Introvert" | "Ambivert" | "Social" | null {
  if (extraversion == null || !Number.isFinite(extraversion) || extraversion < 1 || extraversion > 5) return null;
  return extraversion <= 2.5 ? "Introvert" : extraversion >= 3.5 ? "Social" : "Ambivert";
}
