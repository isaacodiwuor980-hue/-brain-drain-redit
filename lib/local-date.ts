/**
 * Local calendar-date utilities.
 *
 * HTML `<input type="date">` yields a calendar string ("YYYY-MM-DD"). Passing
 * that string straight to `new Date("YYYY-MM-DD")` parses as UTC midnight, which
 * shifts one calendar day earlier in every timezone west of UTC when formatted
 * back in local time. Similarly, `toISOString().slice(0, 10)` uses the UTC day
 * instead of the user's local day for daily habits, missions, and challenges.
 */

const DATE_INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Formats a Date or epoch-millisecond timestamp as a local `YYYY-MM-DD` string.
 */
export function formatLocalDate(input: Date | number = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError("Invalid date passed to formatLocalDate.");
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Parses an HTML date input (`YYYY-MM-DD`) into local noon epoch milliseconds so
 * the selected calendar day never shifts across UTC offsets or DST boundaries.
 */
export function parseLocalDateInput(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const match = DATE_INPUT_RE.exec(trimmed);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const localNoon = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    !Number.isFinite(localNoon.getTime()) ||
    localNoon.getFullYear() !== year ||
    localNoon.getMonth() !== month - 1 ||
    localNoon.getDate() !== day
  ) {
    return undefined;
  }
  return localNoon.getTime();
}
