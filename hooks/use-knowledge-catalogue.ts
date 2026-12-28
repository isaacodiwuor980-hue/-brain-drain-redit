import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth/AuthContext";
import { idb } from "@/lib/db";
import { isOwnedLocalPost } from "@/lib/local-record-policy";
import { normalizeTagName } from "@/lib/tagging";
import { LOCAL_POSTS_CHANGED_EVENT } from "@/hooks/use-my-posts";
import type { Brain, Community, Post } from "@/lib/types";

export interface KnowledgeAreaSummary {
  tag: string;
  key: string;
  brainCount: number;
  postCount: number;
  circleCount: number;
  totalCount: number;
}

interface CatalogueSnapshot {
  ownerId: string | null;
  brains: Brain[];
  posts: Post[];
}

const EMPTY_BRAINS: Brain[] = [];
const EMPTY_POSTS: Post[] = [];

function normalizeKnowledgeToken(raw?: string | null): string | null {
  const clean = normalizeTagName(raw ?? "");
  if (!clean) return null;
  if (clean.toLowerCase() === "general") return null;
  return clean;
}

export function normalizeLegacyTopicSlug(slug: string): string {
  return decodeURIComponent(slug).replace(/[-_]+/g, " ").trim();
}

export function extractBrainKnowledgeTags(brain: Pick<Brain, "category" | "tags">): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value?: string) => {
    const clean = normalizeKnowledgeToken(value);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  add(brain.category);
  brain.tags?.forEach(add);
  return out;
}

export function extractCircleKnowledgeTags(
  circle: Pick<Community, "category" | "tags">,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value?: string) => {
    const clean = normalizeKnowledgeToken(value);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  add(circle.category);
  circle.tags?.forEach(add);
  return out;
}

export function useKnowledgeCatalogue(communities: readonly Community[] = []) {
  const auth = useAuth();
  const ownerId = auth?.user?.uid ?? auth?.user?.id ?? null;

  const [snapshot, setSnapshot] = useState<CatalogueSnapshot>({
    ownerId: null,
    brains: EMPTY_BRAINS,
    posts: EMPTY_POSTS,
  });

  const loadSnapshot = useCallback(async (requestedOwner: string | null, cancelledRef: { cancelled: boolean }) => {
    if (!requestedOwner) {
      if (!cancelledRef.cancelled) {
        setSnapshot({ ownerId: null, brains: EMPTY_BRAINS, posts: EMPTY_POSTS });
      }
      return;
    }

    let brains: Brain[];
    let posts: Post[];
    try {
      const allBrains = await idb.getAllStrict<Brain>("brains");
      brains = allBrains.filter((brain) => brain.localOwnerId === requestedOwner);
    } catch {
      brains = EMPTY_BRAINS;
    }

    try {
      const allPosts = await idb.getAllStrict<Post>("posts");
      posts = allPosts
        .filter((post) => isOwnedLocalPost(post, requestedOwner))
        .sort((a, b) => b.createdAt - a.createdAt);
    } catch {
      posts = EMPTY_POSTS;
    }

    if (!cancelledRef.cancelled) {
      setSnapshot({ ownerId: requestedOwner, brains, posts });
    }
  }, []);

  useEffect(() => {
    const ref = { cancelled: false };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs active account IndexedDB catalogue into component state
    void loadSnapshot(ownerId, ref);
    const onPostsChanged = () => {
      void loadSnapshot(ownerId, ref);
    };
    if (typeof window !== "undefined") {
      window.addEventListener(LOCAL_POSTS_CHANGED_EVENT, onPostsChanged);
    }
    return () => {
      ref.cancelled = true;
      if (typeof window !== "undefined") {
        window.removeEventListener(LOCAL_POSTS_CHANGED_EVENT, onPostsChanged);
      }
    };
  }, [ownerId, loadSnapshot]);

  const activeReady = Boolean(ownerId) && snapshot.ownerId === ownerId;
  const brains = activeReady ? snapshot.brains : EMPTY_BRAINS;
  const posts = activeReady ? snapshot.posts : EMPTY_POSTS;

  const knowledgeAreas = useMemo<KnowledgeAreaSummary[]>(() => {
    const map = new Map<
      string,
      { tag: string; brainCount: number; postCount: number; circleCount: number }
    >();

    const touch = (raw: string, bucket: "brain" | "post" | "circle", seenInRecord: Set<string>) => {
      const clean = normalizeKnowledgeToken(raw);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seenInRecord.has(key)) return;
      seenInRecord.add(key);

      const entry = map.get(key) ?? { tag: clean, brainCount: 0, postCount: 0, circleCount: 0 };
      if (bucket === "brain") entry.brainCount += 1;
      else if (bucket === "post") entry.postCount += 1;
      else entry.circleCount += 1;
      map.set(key, entry);
    };

    for (const circle of communities) {
      const seen = new Set<string>();
      if (circle.category) touch(circle.category, "circle", seen);
      circle.tags?.forEach((t) => touch(t, "circle", seen));
    }
    for (const brain of brains) {
      const seen = new Set<string>();
      if (brain.category) touch(brain.category, "brain", seen);
      brain.tags?.forEach((t) => touch(t, "brain", seen));
    }
    for (const post of posts) {
      const seen = new Set<string>();
      post.tags?.forEach((t) => touch(t, "post", seen));
    }

    return [...map.entries()]
      .map(([key, counts]) => ({
        key,
        ...counts,
        totalCount: counts.brainCount + counts.postCount + counts.circleCount,
      }))
      .sort((a, b) => b.totalCount - a.totalCount || a.tag.localeCompare(b.tag));
  }, [communities, brains, posts]);

  const postsForCircle = useCallback(
    (circleId: string): Post[] => {
      if (!circleId) return EMPTY_POSTS;
      return posts.filter((post) => post.communityId === circleId);
    },
    [posts],
  );

  const brainsForKeywords = useCallback(
    (keywords: readonly string[]): Brain[] => {
      const terms = keywords
        .map((k) => normalizeKnowledgeToken(k)?.toLowerCase())
        .filter((k): k is string => Boolean(k));
      if (terms.length === 0) return EMPTY_BRAINS;
      return brains.filter((brain) => {
        const haystacks = [brain.title, brain.category, ...(brain.tags ?? [])]
          .filter(Boolean)
          .map((s) => s.toLowerCase());
        return terms.some((term) => haystacks.some((h) => h.includes(term) || term.includes(h)));
      });
    },
    [brains],
  );

  const circlesForKeywords = useCallback(
    (keywords: readonly string[]): Community[] => {
      const terms = keywords
        .map((k) => normalizeKnowledgeToken(k)?.toLowerCase())
        .filter((k): k is string => Boolean(k));
      if (terms.length === 0) return [];
      return communities.filter((circle) => {
        const haystacks = [circle.name, circle.category ?? "", circle.description, ...(circle.tags ?? [])]
          .filter(Boolean)
          .map((s) => s.toLowerCase());
        return terms.some((term) => haystacks.some((h) => h.includes(term) || term.includes(h)));
      });
    },
    [communities],
  );

  return {
    brains,
    posts,
    knowledgeAreas,
    postsForCircle,
    brainsForKeywords,
    circlesForKeywords,
    refreshCatalogue: () => void loadSnapshot(ownerId, { cancelled: false }),
  };
}
