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
} from "./weighted-vote-availability";

afterEach(() => {
  state.apiEnabled = true;
  state.sharedPosts = true;
  state.sharedComments = true;
  state.weightedVoting = true;
});

describe("client weighted-vote availability gates", () => {
  it("requires API, shared-post and weighted-vote gates for original posts", () => {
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

  it("never enables weighted voting for comments, regardless of client flags", () => {
    expect(weightedCommentVotingAvailable()).toBe(false);
    state.apiEnabled = false;
    state.sharedComments = false;
    state.weightedVoting = false;
    expect(weightedCommentVotingAvailable()).toBe(false);
    state.apiEnabled = true;
    state.sharedComments = true;
    state.weightedVoting = true;
    expect(weightedCommentVotingAvailable()).toBe(false);
  });
});
