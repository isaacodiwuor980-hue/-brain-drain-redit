/**
 * Offers and needs are written from opposite sides ("math_help" needed,
 * "math_tutoring" offered). Both reduce to one topic so they can meet.
 * A fixed list, so every match can be explained.
 */
const FILLER = new Set(["help", "tutoring", "tutor", "lessons", "classes", "support", "coaching"]);
/** Leading phrases that say how, not what: "help_with_math" is about math. */
const PREFIXES = ["looking_for_", "need_", "selling_", "help_with_", "help_in_", "teaching_", "learning_", "tutoring_in_", "lessons_in_"];
const ALIASES: Record<string, readonly string[]> = {
  math: ["maths", "mathematics"],
  mentoring: ["mentorship", "mentor"],
  web_dev: ["webdev", "web-dev", "web_development", "website_development"],
  accounting: ["bookkeeping", "accountant"],
  childcare: ["babysitting"],
  repairs: ["repair"],
  design: ["graphic_design"],
  web_design: ["website_design"],
  delivery: ["deliveries"],
  customer: ["client", "buyer", "wholesale_buyer"],
};
/** Words whose final "s" is not a plural. */
const NOT_PLURAL = new Set(["news", "business", "analysis", "physics", "logistics", "analytics", "electronics", "sales", "graphics", "economics", "gas", "bus", "diagnosis"]);

/** "seeds" and "seed" are one topic. Only the last word changes. */
function singular(tag: string): string {
  const word = tag.slice(tag.lastIndexOf("_") + 1);
  if (word.length < 4 || NOT_PLURAL.has(word) || !word.endsWith("s") || /(ss|us|is)$/.test(word)) return tag;
  if (word.endsWith("ies")) return `${tag.slice(0, -3)}y`;
  return tag.slice(0, -1);
}
const CANONICAL = new Map(Object.entries(ALIASES).flatMap(([key, list]) => list.map((a) => [a, key] as const)));

export function canonicalTag(input: string): string {
  // "web-design" and "web_design" are the same words.
  const raw = input.replace(/-+/g, "_");
  const prefix = PREFIXES.find((p) => raw.startsWith(p) && raw.length > p.length);
  const tag = prefix ? raw.slice(prefix.length) : raw;
  const direct = CANONICAL.get(tag) ?? CANONICAL.get(singular(tag));
  if (direct) return direct;
  const parts = tag.split("_");
  while (parts.length > 1 && FILLER.has(parts[parts.length - 1])) parts.pop();
  const stem = parts.join("_");
  return CANONICAL.get(stem) ?? CANONICAL.get(singular(stem)) ?? singular(stem);
}

export const canonicalTags = (tags: readonly string[]): string[] => [...new Set(tags.map(canonicalTag))];

/** Every stored spelling that means the same as `tags`, for the database overlap query. */
export function tagVariants(tags: readonly string[]): string[] {
  const out = new Set<string>(tags);
  for (const key of canonicalTags(tags)) {
    const plural = key.endsWith("y") ? [`${key}s`, `${key.slice(0, -1)}ies`] : [`${key}s`];
    for (const base of [key, ...plural, ...(ALIASES[key] ?? []).flatMap((a) => [a, `${a}s`])]) {
      out.add(base);
      for (const prefix of PREFIXES) out.add(`${prefix}${base}`);
      for (const filler of FILLER) out.add(`${base}_${filler}`);
    }
  }
  for (const tag of [...out]) if (tag.includes("_")) out.add(tag.replace(/_/g, "-"));
  return [...out].sort();
}
