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
  // Punctuation must not mint a second field: "medicine." is still medicine.
  const key = tag.normalize("NFKC").trim().toLowerCase().replace(/[\s_.:-]+/g, "-").replace(/^-|-$/g, "");
  return DOMAIN_BY_ALIAS.get(key) ?? key;
}

/** A task scored below this counts against the person. */
export const TASK_PASS_SCORE = 0.5;

/** null = neither for nor against (unresolved, unscored or honest mistake). */
function polarity(e: EvidenceEvent): boolean | null {
  if (e.type === "prediction_resolved") {
    // 50/50 says "I do not know": neither a success nor a failure. It still counts in the accuracy score.
    return e.probability == null || e.outcome == null || e.probability === 0.5 ? null : (e.probability - e.outcome) ** 2 < 0.25;
  }
  if (e.type === "claim_resolution") {
    return e.resolution === "verified" ? true : e.resolution === "debunked" ? false : null;
  }
  if (e.type === "task_solution_verified") {
    return e.outcome == null ? null : e.outcome >= TASK_PASS_SCORE;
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

/** Keep-thresholds sit below entry ones so a label does not flip with each passing week. */
const KEEP = { contributorScore: 2.4, expertScore: 8, maxFailureRate: 0.15, maxBrier: 0.22 } as const;

const sourceKey = (e: EvidenceEvent) => (e.sourceId ? `${e.userId}\n${e.type}\n${e.sourceId}` : null);

/** One person's judgement cannot undo a result that was checked against an artifact or outcome. */
const overrides = (next: EvidenceEvent, old: EvidenceEvent) =>
  next.method !== "human_adjudication" || old.method === "human_adjudication";

/** Re-checks of one source count once; the latest result wins. Input is oldest first. */
function latestPerSource(events: readonly EvidenceEvent[]): EvidenceEvent[] {
  const latest = new Map<string | number, EvidenceEvent>();
  events.forEach((e, i) => {
    const key = sourceKey(e) ?? i;
    const old = latest.get(key);
    if (!old || overrides(e, old)) latest.set(key, e);
  });
  return [...latest.values()];
}

/** Running totals for one person, so replaying years of history stays linear. */
class Tally {
  private score = 0;
  private at = 0;
  positives = 0;
  private failures = 0;
  private objective = 0;
  private predictions = 0;
  private brierSum = 0;
  private readonly times = new Map<number, number>();
  private readonly months = new Map<string, number>();
  private readonly verifiers = new Map<string, number>();
  private readonly current = new Map<string, EvidenceEvent>();

  advance(t: number): void {
    this.score *= 2 ** (-(t - this.at) / EXPERTISE_LIMITS.halfLifeMs);
    this.at = t;
  }

  /** `e.at` must equal the current time; a re-check first withdraws the old result. */
  add(e: EvidenceEvent): void {
    const key = sourceKey(e);
    if (key) {
      const old = this.current.get(key);
      if (old && !overrides(e, old)) return;
      if (old) this.apply(old, -1);
      this.current.set(key, e);
    }
    this.apply(e, 1);
  }

  private apply(e: EvidenceEvent, sign: 1 | -1): void {
    const bump = <K,>(map: Map<K, number>, key: K) => {
      const next = (map.get(key) ?? 0) + sign;
      if (next > 0) map.set(key, next);
      else map.delete(key);
    };
    if (e.method !== "human_adjudication") this.objective += sign;
    if (e.type === "prediction_resolved" && e.probability != null && e.outcome != null) {
      this.predictions += sign;
      this.brierSum += sign * (e.probability - e.outcome) ** 2;
    }
    const good = polarity(e);
    if (good === null) return;
    const decay = 2 ** (-(this.at - e.at) / EXPERTISE_LIMITS.halfLifeMs);
    this.score += sign * (good ? decay : -2 * decay);
    if (!good) {
      this.failures += sign;
      return;
    }
    this.positives += sign;
    bump(this.times, e.at);
    bump(this.months, new Date(e.at).toISOString().slice(0, 7));
    bump(this.verifiers, e.verifiedBy ?? e.method);
  }

  /** How the record measures up at the current time. */
  assess(domain: string, userId: string, seeds: ReadonlySet<string>) {
    const L = EXPERTISE_LIMITS;
    const { score, positives, failures, months, verifiers } = this;
    const failureRate = positives + failures ? failures / (positives + failures) : 0;
    const brier = this.predictions < L.minPredictions ? 0 : this.brierSum / this.predictions;
    // One non-expert account vouching alone is not enough, however trusted.
    const corroborated = verifiers.size >= 2 || [...verifiers.keys()].some((v) => seeds.has(v)) || this.objective > 0;
    // Times arrive oldest first, so the map's first key is the oldest still held.
    let span = 0;
    if (this.times.size) {
      const oldest = this.times.keys().next().value as number;
      let newest = oldest;
      for (const t of this.times.keys()) if (t > newest) newest = t;
      span = newest - oldest;
    }
    const credentialOk = !CREDENTIAL_DOMAINS.has(domain) || seeds.has(userId);
    const sustained = months.size >= L.expertMonths && span >= L.expertSpanMs &&
      verifiers.size >= L.expertVerifiers && credentialOk;
    const missing = [
      score < L.expertScore && "more verified work",
      months.size < L.expertMonths && `work in at least ${L.expertMonths} different months`,
      span < L.expertSpanMs && "a record spanning six months",
      verifiers.size < L.expertVerifiers && "a second independent verifier",
      failureRate > L.maxFailureRate && "fewer disproved claims",
      brier > L.maxBrier && "more accurate predictions",
      !credentialOk && "a verified credential",
    ].filter((m): m is string => typeof m === "string");
    return {
      missing,
      enter: {
        contributor: corroborated && score >= L.contributorScore && failureRate <= 0.3,
        expert: corroborated && missing.length === 0,
      },
      keep: {
        contributor: corroborated && score >= KEEP.contributorScore && failureRate <= 0.3,
        expert: corroborated && sustained && score >= KEEP.expertScore &&
          failureRate <= KEEP.maxFailureRate && brier <= KEEP.maxBrier,
      },
    };
  }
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
  // A fixed order, so database row order cannot change a sum or a tie.
  const scoped = events
    .filter((e) => canonicalDomain(e.domain) === domain && e.at <= now)
    .sort((a, b) =>
      a.at - b.at || a.userId.localeCompare(b.userId) || (a.sourceId ?? "").localeCompare(b.sourceId ?? "") ||
      (a.verifiedBy ?? "").localeCompare(b.verifiedBy ?? ""));
  const trust = trustRank(latestPerSource(scoped), seeds);
  const threshold = seeds.size ? L.verifierTrust / seeds.size : Infinity;
  const own = scoped.filter((e) => {
    if (e.userId !== userId || e.verifiedBy === userId) return false;
    if (e.method !== "human_adjudication") return true;
    return e.verifiedBy !== null && (seeds.has(e.verifiedBy) || (trust.get(e.verifiedBy) ?? 0) >= threshold);
  });

  // Replay the person's history: a level is entered at the higher bar and kept
  // at the lower one. Nothing is stored; the same rows always give the same answer.
  const held = { contributor: false, expert: false };
  const tally = new Tally();
  const step = () => {
    const result = tally.assess(domain, userId, seeds);
    for (const level of ["contributor", "expert"] as const) {
      held[level] = result.enter[level] || (held[level] && result.keep[level]);
    }
    return result;
  };
  for (let i = 0; i < own.length; ) {
    const t = own[i].at;
    tally.advance(t);
    step(); // decay just before new work
    while (i < own.length && own[i].at === t) tally.add(own[i++]);
    step();
  }
  tally.advance(now);
  const current = step();
  if (!held.contributor && !held.expert) return null;

  const expert = held.expert;
  const name = domain.replace(/[-_.:]+/g, " ");
  return {
    domain,
    level: expert ? "expert" : "contributor",
    label: expert ? `Expert in ${name}` : `Active contributor in ${name}`,
    verifiedEvidence: tally.positives,
    missing: expert && current.missing.length ? ["recent verified work, to keep this label"] : current.missing,
  };
}

/** Self-reported only: from the BFI-10 test the person chose to take. */
export function socialStyleLabel(extraversion: number | null | undefined): "Introvert" | "Ambivert" | "Social" | null {
  if (extraversion == null || !Number.isFinite(extraversion) || extraversion < 1 || extraversion > 5) return null;
  return extraversion <= 2.5 ? "Introvert" : extraversion >= 3.5 ? "Social" : "Ambivert";
}
