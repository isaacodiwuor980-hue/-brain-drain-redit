import { getPostDownvoteCount, getPostUpvoteCount, Post } from "./types";

const unique = (values: string[]) => Array.from(new Set(values));
const DISALLOWED_REACTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function safeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function ownStringList(record: Record<string, string[] | undefined>, key: string): string[] {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return [];
  const value = record[key];
  return Array.isArray(value) ? value : [];
}

function ownCount(record: Record<string, number | undefined>, key: string): number {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return 0;
  return safeCount(record[key]);
}

export interface PostReactionResult {
  post: Post;
  active: boolean;
}

/**
 * Applies the local Quora-style vote rules without coupling them to IndexedDB.
 * Upvotes and downvotes are mutually exclusive for a user; clicking the active
 * vote again removes it. Legacy love/like data is folded into upvotes once a
 * post is interacted with.
 */
export function togglePostReaction(
  post: Post,
  reactionType: string,
  currentUserId = "me",
): PostReactionResult {
  if (!reactionType || DISALLOWED_REACTION_KEYS.has(reactionType)) {
    return { post, active: false };
  }

  const existingUserReactions = post.userReactions || {};
  const upvoteUsers = unique([
    ...ownStringList(existingUserReactions, "upvote"),
    ...ownStringList(existingUserReactions, "like"),
    ...ownStringList(existingUserReactions, "love"),
  ]);
  const downvoteUsers = unique(ownStringList(existingUserReactions, "downvote"));
  const reactions = { ...post.reactions };

  // Convert old reaction keys when a post is touched so future writes use the
  // explicit vote model without changing the displayed count for old posts.
  reactions.upvote = safeCount(getPostUpvoteCount(post));
  reactions.downvote = safeCount(getPostDownvoteCount(post));
  delete reactions.love;
  delete reactions.like;

  let active = false;
  const userReactions = { ...existingUserReactions };

  if (reactionType === "upvote" || reactionType === "downvote") {
    const currentUsers = reactionType === "upvote" ? upvoteUsers : downvoteUsers;
    const oppositeType = reactionType === "upvote" ? "downvote" : "upvote";
    const oppositeUsers = reactionType === "upvote" ? downvoteUsers : upvoteUsers;
    const hasReacted = currentUsers.includes(currentUserId);

    if (hasReacted) {
      currentUsers.splice(currentUsers.indexOf(currentUserId), 1);
      reactions[reactionType] = Math.max(0, reactions[reactionType] - 1);
    } else {
      const oppositeIndex = oppositeUsers.indexOf(currentUserId);
      if (oppositeIndex >= 0) {
        oppositeUsers.splice(oppositeIndex, 1);
        reactions[oppositeType] = Math.max(0, reactions[oppositeType] - 1);
      }
      currentUsers.push(currentUserId);
      reactions[reactionType] += 1;
      active = true;
    }

    delete userReactions.like;
    delete userReactions.love;
    userReactions.upvote = upvoteUsers;
    userReactions.downvote = downvoteUsers;
  } else {
    const reactionUsers = unique(ownStringList(existingUserReactions, reactionType));
    const currentCount = ownCount(reactions, reactionType);
    const hasReacted = reactionUsers.includes(currentUserId);

    if (hasReacted) {
      reactionUsers.splice(reactionUsers.indexOf(currentUserId), 1);
      reactions[reactionType] = Math.max(0, currentCount - 1);
    } else {
      reactionUsers.push(currentUserId);
      reactions[reactionType] = currentCount + 1;
      active = true;
    }

    userReactions[reactionType] = reactionUsers;
  }

  return {
    post: {
      ...post,
      reactions,
      userReactions,
      ...(reactionType === "repost" ? { repostCount: reactions.repost || 0 } : {}),
    },
    active,
  };
}
