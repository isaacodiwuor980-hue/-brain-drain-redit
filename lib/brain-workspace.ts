/**
 * Per-Brain workspace collections: wiki pages, issues, discussions.
 *
 * These back the restored Brain Settings features with REAL local-first
 * behavior (audit L-3 follow-up: controls must deliver value, not
 * decoration). Storage is device-local under `mindspool-local-` keys and
 * labelled local in the UI (AGENTS.md). Shared/collaborative versions
 * arrive with the release gates (docs/RELEASE_GATE_STATUS_2026-12-18.md) —
 * until then these are honest owner-scoped working surfaces.
 */
export interface WikiPage {
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface BrainIssue {
  id: string;
  title: string;
  body: string;
  status: "open" | "closed";
  labels: string[];
  createdAt: number;
  updatedAt: number;
}

export interface DiscussionMessage {
  id: string;
  author: string;
  body: string;
  createdAt: number;
}

export interface DiscussionThread {
  id: string;
  title: string;
  messages: DiscussionMessage[];
  createdAt: number;
  updatedAt: number;
}

export type WorkspaceKind = "wiki" | "issues" | "discussions";

export const ISSUE_LABELS = ["bug", "idea", "question", "task"] as const;

const MAX_TITLE = 200;
const MAX_BODY = 20_000;
const MAX_ITEMS = 200;

type WorkspaceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function key(kind: WorkspaceKind, brainId: string): string {
  return `mindspool-local-${kind}-${brainId}`;
}

function load<T extends { id: string }>(
  kind: WorkspaceKind,
  brainId: string,
  storage: WorkspaceStorage,
): T[] {
  try {
    const raw = storage.getItem(key(kind, brainId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as T[]).filter((item) => item && typeof item.id === "string").slice(0, MAX_ITEMS)
      : [];
  } catch {
    return [];
  }
}

function persist<T extends { id: string }>(
  kind: WorkspaceKind,
  brainId: string,
  items: T[],
  storage: WorkspaceStorage,
): void {
  try {
    storage.setItem(key(kind, brainId), JSON.stringify(items.slice(0, MAX_ITEMS)));
  } catch {
    // Quota/unavailable: workspace features must never break the app.
  }
}

function cleanText(value: string, max: number): string {
  return value.slice(0, max);
}

export function loadWikiPages(
  brainId: string,
  storage: WorkspaceStorage = window.localStorage,
): WikiPage[] {
  return load<WikiPage>("wiki", brainId, storage);
}

export function saveWikiPage(
  brainId: string,
  page: WikiPage,
  storage: WorkspaceStorage = window.localStorage,
): WikiPage[] {
  const items = load<WikiPage>("wiki", brainId, storage);
  const cleaned: WikiPage = {
    ...page,
    title: cleanText(page.title, MAX_TITLE),
    body: cleanText(page.body, MAX_BODY),
    updatedAt: Date.now(),
  };
  const next = items.some((p) => p.id === cleaned.id)
    ? items.map((p) => (p.id === cleaned.id ? cleaned : p))
    : [...items, cleaned];
  persist("wiki", brainId, next, storage);
  return next;
}

export function deleteWikiPage(
  brainId: string,
  pageId: string,
  storage: WorkspaceStorage = window.localStorage,
): WikiPage[] {
  const next = load<WikiPage>("wiki", brainId, storage).filter((p) => p.id !== pageId);
  persist("wiki", brainId, next, storage);
  return next;
}

export function loadIssues(
  brainId: string,
  storage: WorkspaceStorage = window.localStorage,
): BrainIssue[] {
  return load<BrainIssue>("issues", brainId, storage);
}

export function saveIssue(
  brainId: string,
  issue: BrainIssue,
  storage: WorkspaceStorage = window.localStorage,
): BrainIssue[] {
  const items = load<BrainIssue>("issues", brainId, storage);
  const cleaned: BrainIssue = {
    ...issue,
    title: cleanText(issue.title, MAX_TITLE),
    body: cleanText(issue.body, MAX_BODY),
    labels: (issue.labels ?? [])
      .filter((l) => (ISSUE_LABELS as readonly string[]).includes(l))
      .slice(0, 8),
    updatedAt: Date.now(),
  };
  const next = items.some((i) => i.id === cleaned.id)
    ? items.map((i) => (i.id === cleaned.id ? cleaned : i))
    : [...items, cleaned];
  persist("issues", brainId, next, storage);
  return next;
}

export function deleteIssue(
  brainId: string,
  issueId: string,
  storage: WorkspaceStorage = window.localStorage,
): BrainIssue[] {
  const next = load<BrainIssue>("issues", brainId, storage).filter((i) => i.id !== issueId);
  persist("issues", brainId, next, storage);
  return next;
}

export function loadDiscussions(
  brainId: string,
  storage: WorkspaceStorage = window.localStorage,
): DiscussionThread[] {
  return load<DiscussionThread>("discussions", brainId, storage);
}

export function saveDiscussion(
  brainId: string,
  thread: DiscussionThread,
  storage: WorkspaceStorage = window.localStorage,
): DiscussionThread[] {
  const items = load<DiscussionThread>("discussions", brainId, storage);
  const cleaned: DiscussionThread = {
    ...thread,
    title: cleanText(thread.title, MAX_TITLE),
    messages: (thread.messages ?? []).slice(-200).map((m) => ({
      ...m,
      author: cleanText(m.author, 80),
      body: cleanText(m.body, MAX_BODY),
    })),
    updatedAt: Date.now(),
  };
  const next = items.some((t) => t.id === cleaned.id)
    ? items.map((t) => (t.id === cleaned.id ? cleaned : t))
    : [...items, cleaned];
  persist("discussions", brainId, next, storage);
  return next;
}

export function deleteDiscussion(
  brainId: string,
  threadId: string,
  storage: WorkspaceStorage = window.localStorage,
): DiscussionThread[] {
  const next = load<DiscussionThread>("discussions", brainId, storage).filter(
    (t) => t.id !== threadId,
  );
  persist("discussions", brainId, next, storage);
  return next;
}

/**
 * Wiki editing permission. `wikisRestrictedToOwner` enforces real
 * owner-only editing against the device-local account scope.
 */
export function canEditWiki(
  brain: { localOwnerId?: string },
  activeOwnerId: string | null,
  restricted: boolean | undefined,
): boolean {
  if (!activeOwnerId) return false;
  if (!restricted) return true;
  return brain.localOwnerId === activeOwnerId;
}
