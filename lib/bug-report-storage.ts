/**
 * Safely append a locally stored bug report without discarding unreadable data.
 * Returns the serialized next value; the caller remains responsible for
 * confirming that localStorage.setItem succeeds before showing success.
 */
export function appendLocalBugReport(
  serializedReports: string | null,
  report: unknown,
): string {
  let existing: unknown;
  try {
    existing = serializedReports === null ? [] : JSON.parse(serializedReports);
  } catch {
    throw new Error("Saved bug reports cannot be read. Existing local data was left unchanged.");
  }

  if (!Array.isArray(existing)) {
    throw new Error("Saved bug reports have an invalid format. Existing local data was left unchanged.");
  }

  return JSON.stringify([...existing, report]);
}
