/**
 * Offers and needs are written from opposite sides ("math_help" needed,
 * "math_tutoring" offered). Both reduce to one topic so they can meet.
 * A fixed list, so every match can be explained.
 */
const FILLER = new Set(["help", "tutoring", "tutor", "lessons", "classes", "support", "coaching"]);
/** Leading phrases that say how, not what: "help_with_math" is about math. */
const PREFIXES = ["help_with_", "help_in_", "teaching_", "learning_", "tutoring_in_", "lessons_in_"];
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
};
const CANONICAL = new Map(Object.entries(ALIASES).flatMap(([key, list]) => list.map((a) => [a, key] as const)));

export function canonicalTag(input: string): string {
  // "web-design" and "web_design" are the same words.
  const raw = input.replace(/-+/g, "_");
  const prefix = PREFIXES.find((p) => raw.startsWith(p) && raw.length > p.length);
  const tag = prefix ? raw.slice(prefix.length) : raw;
  const direct = CANONICAL.get(tag);
  if (direct) return direct;
  const parts = tag.split("_");
  while (parts.length > 1 && FILLER.has(parts[parts.length - 1])) parts.pop();
  const stem = parts.join("_");
  return CANONICAL.get(stem) ?? stem;
}

export const canonicalTags = (tags: readonly string[]): string[] => [...new Set(tags.map(canonicalTag))];

/** Every stored spelling that means the same as `tags`, for the database overlap query. */
export function tagVariants(tags: readonly string[]): string[] {
  const out = new Set<string>(tags);
  for (const key of canonicalTags(tags)) {
    for (const base of [key, ...(ALIASES[key] ?? [])]) {
      out.add(base);
      for (const prefix of PREFIXES) out.add(`${prefix}${base}`);
      for (const filler of FILLER) out.add(`${base}_${filler}`);
    }
  }
  for (const tag of [...out]) if (tag.includes("_")) out.add(tag.replace(/_/g, "-"));
  return [...out].sort();
}
