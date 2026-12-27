import { describe, expect, it } from "vitest";
import type { Brain, Node, Post, SkillEntry } from "./types";
import {
  canMutateCachedPostLocally,
  canReadCachedPost,
  isOwnedLocalBrain,
  isOwnedLocalNode,
  isOwnedLocalSkill,
} from "./local-record-policy";

const OWNER = "owner-a";
const skill = (overrides: Partial<SkillEntry> = {}): SkillEntry => ({
  id: "skill-1",
  localOwnerId: OWNER,
  domain: "test",
  version: "v1",
  title: "Owned skill",
  authorName: "Alice",
  steps: [{ order: 1, action: "Do the step", why: "Because it works", keywords: ["test"] }],
  status: "private",
  createdAt: 1,
  ...overrides,
});

describe("local ownership policy", () => {
  it("accepts a complete owned Skill and rejects foreign or malformed steps", () => {
    expect(isOwnedLocalSkill(skill(), OWNER)).toBe(true);
    expect(isOwnedLocalSkill(skill({ localOwnerId: "owner-b" }), OWNER)).toBe(false);
    expect(isOwnedLocalSkill(skill({ steps: [null as never] }), OWNER)).toBe(false);
    expect(isOwnedLocalSkill(skill({ steps: [{ order: 1, action: 4, why: "bad" } as never] }), OWNER)).toBe(false);
    expect(isOwnedLocalSkill(skill({ status: "published" }), null)).toBe(false);
  });

  it("requires an explicit owner and valid Brain/node identity", () => {
    const brain = { id: "brain-1", localOwnerId: OWNER, title: "Brain" } as unknown as Brain;
    const node = { id: "node-1", brain_id: "brain-1", localOwnerId: OWNER, node_type: "question" } as unknown as Node;
    expect(isOwnedLocalBrain(brain, OWNER)).toBe(true);
    expect(isOwnedLocalBrain({ ...brain, localOwnerId: undefined }, OWNER)).toBe(false);
    expect(isOwnedLocalNode(node, OWNER, "brain-1")).toBe(true);
    expect(isOwnedLocalNode({ ...node, brain_id: "brain-2" }, OWNER, "brain-1")).toBe(false);
  });

  it("allows reads of explicit public cache rows but never their local writes", () => {
    const post = {
      id: "post-1",
      userId: "owner-b",
      content: "public",
      createdAt: 1,
      audience: "public",
    } as unknown as Post;
    expect(canReadCachedPost(post, OWNER)).toBe(true);
    expect(canMutateCachedPostLocally(post, OWNER)).toBe(false);
    expect(canReadCachedPost({ ...post, audience: "private" }, OWNER)).toBe(false);
  });
});
