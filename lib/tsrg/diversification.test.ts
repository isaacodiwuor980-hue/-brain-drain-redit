import { describe, expect, it } from "vitest";
import * as pipeline from "./feed-pipeline";
import type { FeedCandidate } from "./feed-pipeline";
type Caps = { windowSize: number; author: number; topic: number; source: number };
const diversify = (
  pipeline as typeof pipeline & {
    diversifyOffline?: (items: readonly FeedCandidate[], caps: Caps) => FeedCandidate[];
  }
).diversifyOffline;
const post = (id: string, author: string, topic: string, source: string): FeedCandidate => ({
  id,
  author,
  topic,
  source,
  signals: { quality: 0.5, relevance: 0.5 },
});

describe("offline diversity pass", () => {
  it("promotes a different author and topic when available without dropping posts", () => {
    expect(typeof diversify).toBe("function");
    const data = [
      post("a", "same", "one", "x"),
      post("b", "same", "one", "x"),
      post("c", "other", "two", "y"),
    ];
    expect(
      diversify!(data, { windowSize: 3, author: 1, topic: 1, source: 2 }).map((p) => p.id),
    ).toEqual(["a", "c", "b"]);
    expect(data.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
  it("keeps all items when no compliant alternative exists and is deterministic", () => {
    expect(typeof diversify).toBe("function");
    const data = [post("a", "same", "one", "x"), post("b", "same", "one", "x")];
    const caps = { windowSize: 4, author: 1, topic: 1, source: 1 };
    for (let i = 0; i < 100; i++)
      expect(diversify!(data, caps).map((p) => p.id)).toEqual(["a", "b"]);
    expect(diversify!([], caps)).toEqual([]);
  });
  it("matches the prior rolling-window semantics across varied caps", () => {
    expect(typeof diversify).toBe("function");
    const data = Array.from({ length: 31 }, (_, index) =>
      post(`post-${index}`, `author-${index % 5}`, `topic-${index % 7}`, `source-${index % 4}`),
    );

    for (let windowSize = 1; windowSize <= 9; windowSize++) {
      for (let author = 1; author <= windowSize; author++) {
        const caps = {
          windowSize,
          author,
          topic: Math.min(windowSize, 3),
          source: Math.min(windowSize, 2),
        };
        const remaining = [...data];
        const expected: FeedCandidate[] = [];
        while (remaining.length) {
          const recent = expected.slice(-Math.min(expected.length, windowSize - 1));
          if (windowSize === 1) recent.length = 0;
          const eligible = remaining.findIndex(
            (candidate) =>
              recent.filter((item) => item.author === candidate.author).length < caps.author &&
              recent.filter((item) => item.topic === candidate.topic).length < caps.topic &&
              recent.filter((item) => item.source === candidate.source).length < caps.source,
          );
          expected.push(remaining.splice(eligible < 0 ? 0 : eligible, 1)[0]);
        }

        expect(diversify!(data, caps).map((item) => item.id)).toEqual(
          expected.map((item) => item.id),
        );
      }
    }
  });

  it("rejects malformed caps and duplicate candidates", () => {
    expect(typeof diversify).toBe("function");
    const a = post("a", "u", "t", "s");
    const caps = { windowSize: 2, author: 1, topic: 1, source: 1 };
    expect(() => diversify!([a, a], caps)).toThrow(RangeError);
    expect(() => diversify!([a], { ...caps, windowSize: 0 })).toThrow(RangeError);
    expect(() => diversify!([a], { ...caps, author: 0 })).toThrow(RangeError);
    expect(() => diversify!([a], { ...caps, topic: 3 })).toThrow(RangeError);
  });
});
