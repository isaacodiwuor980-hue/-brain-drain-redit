/**
 * The four weighted positions on an original post, in one place so the screen
 * and the ranking cannot disagree. A weight is ranking influence, not truth.
 */
export const POST_TIERS = [
  { tier: "mouth", label: "Mouth", weight: 0, shown: "0", description: "Say where you stand. Adds no ranking weight." },
  { tier: "lunch", label: "Lunch", weight: 1 / 3, shown: "⅓", description: "A casual position: one third of full weight." },
  { tier: "house", label: "House", weight: 2 / 3, shown: "⅔", description: "A serious position: two thirds of full weight." },
  { tier: "life", label: "Life", weight: 1, shown: "1", description: "Your strongest position: full weight." },
] as const;

export type PostTier = (typeof POST_TIERS)[number]["tier"];

export const POST_TIER_WEIGHTS = Object.fromEntries(POST_TIERS.map((t) => [t.tier, t.weight])) as Record<PostTier, number>;
