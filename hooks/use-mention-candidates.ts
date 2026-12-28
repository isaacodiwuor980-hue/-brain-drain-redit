import { useContext, useMemo } from "react";
import { QueryClientContext, type InfiniteData } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { useCommunities } from "@/hooks/use-communities";
import { useUserSearch } from "@/hooks/use-discover";
import { cleanUsernameHandle, normalizeTagName } from "@/lib/tagging";
import type { Post, TaggedPersonRef } from "@/lib/types";

const MENTION_SEARCH_MIN_CHARS = 3;

interface FeedPageLike {
  posts?: Post[];
}

export interface UseMentionCandidatesOptions {
  mentionQuery?: string;
  tagQuery?: string;
  extraPeople?: TaggedPersonRef[];
  extraTags?: string[];
}

export interface MentionCandidatesResult {
  people: TaggedPersonRef[];
  tags: string[];
  isSearchingUsers: boolean;
  canSearchRemoteDirectory: boolean;
}

/**
 * Collects real, non-fabricated person & hashtag suggestions from:
 *  1) Active authenticated/guest profile,
 *  2) Already-loaded feed posts & optional thread participants,
 *  3) Real Circle tags & loaded post tags,
 *  4) Live discoverable user search (`GET /api/discover/search-users`) when query >= 3 chars.
 */
export function useMentionCandidates({
  mentionQuery = "",
  tagQuery = "",
  extraPeople = [],
  extraTags = [],
}: UseMentionCandidatesOptions = {}): MentionCandidatesResult {
  const auth = useAuth();
  const queryClient = useContext(QueryClientContext);
  const { communities = [] } = useCommunities();

  const normalizedMentionQuery = cleanUsernameHandle(mentionQuery);
  const remoteSearch = useUserSearch?.(normalizedMentionQuery);
  const remoteData = remoteSearch?.data;

  const cachedFeedPosts = useMemo(() => {
    if (!queryClient) return [] as Post[];
    const entries = queryClient.getQueriesData<InfiniteData<FeedPageLike>>({ queryKey: ["posts"] });
    const out: Post[] = [];
    for (const [, data] of entries) {
      if (!data || !Array.isArray(data.pages)) continue;
      for (const page of data.pages) {
        if (Array.isArray(page?.posts)) out.push(...page.posts);
      }
    }
    return out;
  }, [queryClient]);

  const people = useMemo(() => {
    const byHandle = new Map<string, TaggedPersonRef>();
    const addPerson = (candidate: TaggedPersonRef) => {
      const handle = cleanUsernameHandle(candidate.username);
      if (!handle) return;
      const key = handle.toLowerCase();
      const existing = byHandle.get(key);
      if (!existing) {
        byHandle.set(key, {
          ...(candidate.id ? { id: candidate.id } : {}),
          username: handle,
          displayName: candidate.displayName?.trim() || handle,
        });
      } else if (!existing.id && candidate.id) {
        byHandle.set(key, {
          id: candidate.id,
          username: handle,
          displayName: candidate.displayName?.trim() || existing.displayName,
        });
      }
    };

    // 1. Live discoverable users from directory API (highest priority when matched)
    if (Array.isArray(remoteData)) {
      for (const u of remoteData) {
        addPerson({
          id: u.id,
          username: u.username,
          displayName: u.displayName || u.username,
        });
      }
    }

    // 2. Caller-provided participants (e.g. thread commenters or Circle members)
    for (const p of extraPeople) {
      addPerson(p);
    }

    // 3. Active signed-in user / profile
    const activeUser = auth?.user;
    const activeProfile = auth?.profile;
    if (activeProfile?.username) {
      addPerson({
        id: activeProfile.id,
        username: activeProfile.username,
        displayName: activeProfile.displayName || activeUser?.displayName || activeProfile.username,
      });
    } else if (activeUser?.displayName && !activeUser.uid.startsWith("guest-")) {
      const fallbackHandle = activeUser.displayName.replace(/\s+/g, "_").toLowerCase();
      addPerson({
        id: activeUser.uid,
        username: fallbackHandle,
        displayName: activeUser.displayName,
      });
    }

    // 4. Real authors & existing mentions from loaded feed posts
    for (const post of cachedFeedPosts) {
      if (post.authorName && post.userId && !post.userId.startsWith("guest-")) {
        const inferredHandle = post.authorName.replace(/\s+/g, "_").toLowerCase();
        if (/^[A-Za-z0-9_.-]{2,32}$/.test(inferredHandle)) {
          addPerson({
            id: post.userId,
            username: inferredHandle,
            displayName: post.authorName,
          });
        }
      }
      if (Array.isArray(post.mentions)) {
        for (const m of post.mentions) addPerson(m);
      }
    }

    const q = normalizedMentionQuery.toLowerCase();
    const list = Array.from(byHandle.values());
    if (!q) return list.slice(0, 8);
    return list
      .filter(
        (person) =>
          person.username.toLowerCase().includes(q) ||
          person.displayName.toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [remoteData, extraPeople, auth?.user, auth?.profile, cachedFeedPosts, normalizedMentionQuery]);

  const tags = useMemo(() => {
    const byLower = new Map<string, string>();
    const addTag = (raw: string) => {
      const norm = normalizeTagName(raw);
      if (!norm) return;
      const lower = norm.toLowerCase();
      if (!byLower.has(lower)) byLower.set(lower, norm);
    };

    for (const t of extraTags) addTag(t);
    for (const post of cachedFeedPosts) {
      for (const t of post.tags ?? []) addTag(t);
    }
    for (const community of communities) {
      for (const t of community.tags ?? []) addTag(t);
    }

    const q = tagQuery.trim().replace(/^#+/, "").toLowerCase();
    const all = Array.from(byLower.values());
    if (!q) return all.slice(0, 8);
    return all.filter((tag) => tag.toLowerCase().includes(q)).slice(0, 8);
  }, [extraTags, cachedFeedPosts, communities, tagQuery]);

  return {
    people,
    tags,
    isSearchingUsers: normalizedMentionQuery.length >= MENTION_SEARCH_MIN_CHARS && Boolean(remoteSearch?.isFetching),
    canSearchRemoteDirectory: normalizedMentionQuery.length >= MENTION_SEARCH_MIN_CHARS,
  };
}
