/**
 * Membership bookkeeping for Circles.
 *
 * A Circle created on this device belongs to one account, so the creator is the
 * first member and the only steward. Recording their display name at creation
 * keeps the header count and the People list telling the same story — before
 * this, a new Circle said "1 member" while its People tab said no names were
 * recorded.
 */

export interface CreatorMembership {
  memberCount: number;
  memberNames?: string[];
}

export function creatorMembership(displayName: string | undefined | null): CreatorMembership {
  const name = (displayName ?? "").trim();
  if (!name) return { memberCount: 1 };
  return { memberCount: 1, memberNames: [name] };
}

/**
 * Adds a name to a Circle's recorded names, case-insensitively, keeping the
 * stored order. Returns a new array; never mutates the input.
 */
export function addCircleMemberName(names: readonly string[] | undefined, name: string): string[] {
  const trimmed = name.trim();
  const existing = (names ?? []).map((value) => value.trim()).filter(Boolean);
  if (!trimmed) return existing;
  const alreadyListed = existing.some((value) => value.toLowerCase() === trimmed.toLowerCase());
  return alreadyListed ? existing : [...existing, trimmed];
}

/** Removes a name case-insensitively. Never allowed to invent members. */
export function removeCircleMemberName(
  names: readonly string[] | undefined,
  name: string,
): string[] {
  const trimmed = name.trim().toLowerCase();
  return (names ?? [])
    .map((value) => value.trim())
    .filter((value) => value && value.toLowerCase() !== trimmed);
}
