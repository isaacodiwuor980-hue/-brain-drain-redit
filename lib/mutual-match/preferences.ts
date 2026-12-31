/**
 * What a person says about how they like to connect: the languages they speak
 * and a short, versioned "friendship DNA". Everything here is chosen by the
 * person. Nothing is guessed from a name, a country or their writing.
 */

export const MATCH_LANGUAGES = {
  en: "English",
  sw: "Kiswahili",
  fr: "Français",
  ar: "العربية",
  am: "አማርኛ",
  so: "Soomaali",
  ha: "Hausa",
  yo: "Yorùbá",
  ig: "Igbo",
  zu: "isiZulu",
  rw: "Kinyarwanda",
  lg: "Luganda",
  luo: "Dholuo",
  ki: "Gĩkũyũ",
  pt: "Português",
  es: "Español",
  de: "Deutsch",
  hi: "हिन्दी",
  zh: "中文",
  id: "Bahasa Indonesia",
} as const;

export type MatchLanguage = keyof typeof MATCH_LANGUAGES;
export const MAX_LANGUAGES = 5;

/** Bump the version when a question or option changes meaning. */
export const DNA_VERSION = "dna-v1";

export const DNA_QUESTIONS = [
  {
    id: "directness",
    label: "When you disagree with a friend, you usually",
    options: { direct: "Say it straight", gentle: "Raise it gently", later: "Wait for the right moment" },
  },
  {
    id: "setting",
    label: "You connect best",
    options: { pair: "One to one", small: "In a small group", crowd: "In a lively crowd" },
  },
  {
    id: "bond",
    label: "A good friendship for you is built on",
    options: { goals: "Working towards goals", talk: "Deep conversation", fun: "Shared fun", help: "Showing up to help" },
  },
  {
    id: "time",
    label: "About plans and time, you are",
    options: { punctual: "Exact and on time", flexible: "Relaxed and flexible" },
  },
  {
    id: "respect",
    label: "With someone older or more senior, you",
    options: { formal: "Keep it formal", equal: "Talk as equals" },
  },
] as const;

export type DnaAnswers = Record<string, string>;

export interface MatchPreferences {
  languages: MatchLanguage[];
  dna: DnaAnswers;
}

export function cleanLanguages(value: unknown): MatchLanguage[] {
  if (!Array.isArray(value)) return [];
  const known = value.filter(
    (code): code is MatchLanguage => typeof code === "string" && Object.hasOwn(MATCH_LANGUAGES, code),
  );
  return [...new Set(known)].slice(0, MAX_LANGUAGES);
}

/** Keeps only answers that belong to the current questions. */
export function cleanDna(value: unknown): DnaAnswers {
  const answers: DnaAnswers = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return answers;
  for (const question of DNA_QUESTIONS) {
    const answer = (value as Record<string, unknown>)[question.id];
    if (typeof answer === "string" && Object.hasOwn(question.options, answer)) answers[question.id] = answer;
  }
  return answers;
}

/** Share of equal answers; null when fewer than two questions were answered by both. */
export function dnaSimilarity(a: DnaAnswers | null | undefined, b: DnaAnswers | null | undefined): number | null {
  if (!a || !b) return null;
  const shared = Object.keys(a).filter((id) => id in b);
  if (shared.length < 2) return null;
  return shared.filter((id) => a[id] === b[id]).length / shared.length;
}

export function sharedLanguages(a: readonly string[] = [], b: readonly string[] = []): string[] {
  return a.filter((code) => b.includes(code));
}
