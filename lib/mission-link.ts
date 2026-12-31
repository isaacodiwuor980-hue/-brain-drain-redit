/** Only plain http(s) addresses are stored or opened from a mission. */
export function safeMissionLinkUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && !parsed.password
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}
