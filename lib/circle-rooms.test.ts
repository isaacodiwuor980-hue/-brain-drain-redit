import { describe, expect, it } from "vitest";
import { assignRooms, clampRoomSize, leaderSlots, pickRoomLeaders, type RoomCandidate } from "./circle-rooms";

const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `u${from + i}`);
const sizes = (rooms: Map<string, number>) => {
  const counts: Record<number, number> = {};
  for (const room of rooms.values()) counts[room] = (counts[room] ?? 0) + 1;
  return counts;
};

describe("circle rooms", () => {
  it("splits 50,000 members into 50 rooms of 1,000", () => {
    const counts = Object.values(sizes(assignRooms(ids(0, 50_000), new Map(), 1000)));
    expect(counts).toHaveLength(50);
    expect(counts.every((n) => n === 1000)).toBe(true);
  });

  it("never moves existing members and fills gaps before opening a room", () => {
    const first = assignRooms(ids(0, 250), new Map(), 100);
    const stayed = ids(10, 250);
    const next = assignRooms([...stayed, ...ids(250, 270)], first, 100);
    for (const id of stayed) expect(next.get(id)).toBe(first.get(id));
    expect(next.has("u0")).toBe(false);
    expect(Math.max(...next.values())).toBe(3);
  });

  it("keeps room sizes between 100 and 1,000", () => {
    expect(clampRoomSize(5)).toBe(100);
    expect(clampRoomSize(50_000)).toBe(1000);
  });

  it("does not let volume alone, newcomers or reported members lead", () => {
    const base: RoomCandidate = { userId: "", distinctSupporters: 5, postsLast30Days: 3, daysInCircle: 30, upheldReports: 0 };
    const leaders = pickRoomLeaders(
      [
        { ...base, userId: "flooder", distinctSupporters: 1, postsLast30Days: 9000 },
        { ...base, userId: "helpful", distinctSupporters: 40 },
        { ...base, userId: "steady", distinctSupporters: 20 },
        { ...base, userId: "new", distinctSupporters: 99, daysInCircle: 1 },
        { ...base, userId: "reported", distinctSupporters: 99, upheldReports: 1 },
      ],
      100,
    );
    expect(leaders).toEqual(["helpful", "steady"]);
    expect(leaderSlots(1000)).toBe(5);
  });
});
