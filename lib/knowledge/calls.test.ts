import { expect, test } from "vitest";
import { selectKnowledgeCalls, type CallCandidate } from "./calls";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const post = (postId: string, extra: Partial<CallCandidate> = {}): CallCandidate => ({
  postId, authorId: "author", domains: ["farming"], createdAt: NOW - 3_600_000,
  agreeWeight: 0, disagreeWeight: 0, responderIds: [], damped: false, ...extra,
});
const holders = new Map([["farming", new Set(["me", "peer"])]]);
const ids = (posts: CallCandidate[]) => selectKnowledgeCalls("me", holders, posts, NOW).map((c) => c.postId);

test("only real gaps in the person's field are offered", () => {
  expect(ids([
    post("open"),
    post("mine", { authorId: "me" }),
    post("answered", { responderIds: ["peer"] }),
    post("replied", { responderIds: ["me"] }),
    post("other", { domains: ["law"] }),
    post("stale", { createdAt: NOW - 30 * 86_400_000 }),
    post("brigaded", { damped: true }),
  ])).toEqual(["open"]);
});

test("a divided question comes first, and no more than three are shown", () => {
  const result = ids([post("a"), post("b"), post("c"), post("split", { agreeWeight: 3, disagreeWeight: 2 })]);
  expect(result).toHaveLength(3);
  expect(result[0]).toBe("split");
});

test("someone without a record gets nothing, and reasons carry no vote numbers", () => {
  expect(selectKnowledgeCalls("stranger", holders, [post("open")], NOW)).toEqual([]);
  const [call] = selectKnowledgeCalls("me", holders, [post("split", { agreeWeight: 30, disagreeWeight: 20 })], NOW);
  expect(call.reasons.join(" ")).not.toMatch(/\d/);
});
