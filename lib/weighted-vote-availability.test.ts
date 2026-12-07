import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  apiEnabled: true,
  sharedPosts: true,
  sharedComments: true,
  weightedVoting: true,
}));

vi.mock("./env", () => ({
  env: {
    get apiEnabled() { return state.apiEnabled; },
    features: {
      get sharedPosts() { return state.sharedPosts; },
      get sharedComments() { return state.sharedComments; },
      get weightedVoting() { return state.weightedVoting; },
    },
  },
}));

import {
  weightedCommentVotingAvailable,
  weightedPostVotingAvailable,
  weightedVoteTargetAvailable,
} from "./weighted-vote-availability";

afterEach(() => {
  state.apiEnabled = true;
  state.sharedPosts = true;
  state.sharedComments = true;
  state.weightedVoting = true;
});

describe("client weighted-vote availability gates", () => {
  it("requires API, shared-post and weighted-vote gates for posts", () => {
    expect(weightedPostVotingAvailable()).toBe(true);
    state.sharedPosts = false;
    expect(weightedPostVotingAvailable()).toBe(false);
    state.sharedPosts = true;
    state.weightedVoting = false;
    expect(weightedPostVotingAvailable()).toBe(false);
    state.weightedVoting = true;
    state.apiEnabled = false;
    expect(weightedPostVotingAvailable()).toBe(false);
  });

  it("requires API, shared-comment and weighted-vote gates for comments", () => {
    expect(weightedCommentVotingAvailable()).toBe(true);
    state.sharedComments = false;
    expect(weightedCommentVotingAvailable()).toBe(false);
    state.sharedComments = true;
    state.weightedVoting = false;
    expect(weightedCommentVotingAvailable()).toBe(false);
    state.weightedVoting = true;
    state.apiEnabled = false;
    expect(weightedCommentVotingAvailable()).toBe(false);
  });

  it("does not couple comment availability to the posts feature gate", () => {
    state.sharedPosts = false;
    expect(weightedCommentVotingAvailable()).toBe(true);
    state.sharedComments = false;
    expect(weightedPostVotingAvailable()).toBe(false);
  });
});


describe("target-specific weighted-vote gate selection", () => {
  it("routes post targets through the post gate and comment targets through the comment gate", () => {
    state.sharedPosts = false;
    expect(weightedVoteTargetAvailable("post")).toBe(false);
    expect(weightedVoteTargetAvailable("comment")).toBe(true);

    state.sharedPosts = true;
    state.sharedComments = false;
    expect(weightedVoteTargetAvailable("post")).toBe(true);
    expect(weightedVoteTargetAvailable("comment")).toBe(false);
  });
});
