/**
 * Splitting a large Circle into small rooms, and choosing who looks after each.
 *
 * Pure rules only. Nothing here is switched on: shared Circle membership is
 * still gated, and the matching schema is a proposal
 * (supabase/proposals/0052_circle_rooms_v1.sql).
 */
export const ROOM_MIN_SIZE = 100;
export const ROOM_MAX_SIZE = 1000;
export const ROOM_DEFAULT_SIZE = 500;

export function clampRoomSize(size: number): number {
  if (!Number.isFinite(size)) return ROOM_DEFAULT_SIZE;
  return Math.min(ROOM_MAX_SIZE, Math.max(ROOM_MIN_SIZE, Math.floor(size)));
}

/**
 * Keeps everyone already in a room where they are, then puts each newcomer in
 * the emptiest room with space, opening a new room only when all are full.
 * `memberIds` should be in join order. Members who left drop out.
 */
export function assignRooms(
  memberIds: readonly string[],
  current: ReadonlyMap<string, number> = new Map(),
  roomSize: number = ROOM_DEFAULT_SIZE,
): Map<string, number> {
  const size = clampRoomSize(roomSize);
  const result = new Map<string, number>();
  const counts = new Map<number, number>();
  const newcomers: string[] = [];
  for (const id of new Set(memberIds)) {
    const room = current.get(id);
    if (room === undefined) {
      newcomers.push(id);
      continue;
    }
    result.set(id, room);
    counts.set(room, (counts.get(room) ?? 0) + 1);
  }
  let nextRoom = Math.max(0, ...counts.keys()) + 1;
  for (const id of newcomers) {
    let target: number | undefined;
    for (const [room, count] of counts) {
      if (count < size && (target === undefined || count < counts.get(target)!)) target = room;
    }
    if (target === undefined) target = nextRoom++;
    result.set(id, target);
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return result;
}

export interface RoomCandidate {
  userId: string;
  /** Different people (not the member) who marked this member's posts helpful. */
  distinctSupporters: number;
  postsLast30Days: number;
  daysInCircle: number;
  upheldReports: number;
}

const LEADER_MIN_DAYS = 7;
const COUNTED_POSTS_CAP = 20;

/** Being valued by others outweighs posting a lot, so flooding cannot win the role. */
export function leaderScore(candidate: RoomCandidate): number {
  return candidate.distinctSupporters * 3 + Math.min(candidate.postsLast30Days, COUNTED_POSTS_CAP);
}

/** About one leader per 100 members, at least two so nobody rules a room alone, at most five. */
export function leaderSlots(roomMemberCount: number): number {
  return Math.min(5, Math.max(2, Math.ceil(roomMemberCount / 100)));
}

export function pickRoomLeaders(candidates: readonly RoomCandidate[], roomMemberCount: number): string[] {
  return candidates
    .filter((c) => c.daysInCircle >= LEADER_MIN_DAYS && c.upheldReports === 0 && c.distinctSupporters > 0)
    .sort((a, b) => leaderScore(b) - leaderScore(a) || a.userId.localeCompare(b.userId))
    .slice(0, leaderSlots(roomMemberCount))
    .map((c) => c.userId);
}
