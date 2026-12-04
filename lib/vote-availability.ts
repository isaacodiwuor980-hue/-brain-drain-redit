/**
 * Client capability hint only. The server remains authoritative and
 * rejects every vote without a verified Supabase session and an atomic DB write.
 * Offline vote submissions are not queued or replayed because a timed-out
 * request may already have committed.
 */
export function votingAvailable(): boolean { return true; }