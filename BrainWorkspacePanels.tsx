/**
 * Brain workspace panels — Wikis / Issues / Discussions.
 *
 * Restores the tabs that the Drawer used to show, now wired to REAL local
 * behaviour (lib/brain-workspace.ts): bounded, owner-keyed, localStorage
 * persistence with honest "saved on this device" labelling (AGENTS.md rule
 * for offline/local state). Cloud sync belongs to a future Supabase schema.
 */
import { useMemo, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BrainIssue,
  DiscussionMessage,
  DiscussionThread,
  ISSUE_LABELS,
  WikiPage,
  canEditWiki,
  deleteIssue,
  deleteWikiPage,
  deleteDiscussion,
  loadIssues,
  loadWikiPages,
  loadDiscussions,
  saveIssue,
  saveWikiPage,
  saveDiscussion,
} from "@/lib/brain-workspace";
import type { Brain } from "@/lib/types";
import { cn } from "@/lib/utils";

const LOCAL_LABEL = "Saved on this device.";

function emptyOr<T>(list: T[], fallback: T[]): T[] {
  return list.length ? list : fallback;
}

interface PanelProps {
  brain: Brain;
  activeOwnerId: string;
}

export function WikiPanel({ brain, activeOwnerId }: PanelProps) {
  const [loadedBrainId, setLoadedBrainId] = useState(brain.id);
  const [pages, setPages] = useState<WikiPage[]>(() => loadWikiPages(brain.id));
  const [openPage, setOpenPage] = useState<WikiPage | null>(null);
  const canEdit = canEditWiki(brain, activeOwnerId, brain.wikisRestrictedToOwner ?? true);

  if (loadedBrainId !== brain.id) {
    setLoadedBrainId(brain.id);
    setPages(loadWikiPages(brain.id));
    setOpenPage(null);
  }

  const upsert = (page: WikiPage) => {
    saveWikiPage(brain.id, page);
    setPages(loadWikiPages(brain.id));
  };
  const remove = (pageId: string) => {
    deleteWikiPage(brain.id, pageId);
    setPages(loadWikiPages(brain.id));
    setOpenPage(null);
  };

  return (
    <div className="space-y-3" data-testid="wiki-panel">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-semibold">Wiki pages</h4>
          <p className="text-xs text-muted-foreground">
            {pages.length} page(s). {LOCAL_LABEL}
          </p>
        </div>
        {canEdit && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setOpenPage({
                id: crypto.randomUUID(),
                title: "",
                body: "",
                createdAt: Date.now(),
                updatedAt: Date.now(),
              })
            }
          >
            <Plus className="mr-1 h-3 w-3" aria-hidden /> New page
          </Button>
        )}
      </div>
      {!canEdit && (
        <p className="rounded-[10px] border border-[#E5DED2] bg-[#F5F1E8] px-3 py-2 text-xs text-muted-foreground">
          This Brain restricts wiki editing to its owner. You can read the pages below.
        </p>
      )}
      <ul className="space-y-2">
        {pages.map((page) => (
          <li key={page.id}>
            <button
              type="button"
              className="w-full rounded-[10px] border border-[#E5DED2] px-3 py-2 text-left hover:bg-muted"
              onClick={() => setOpenPage(page)}
            >
              <p className="text-sm font-medium">{page.title || "Untitled page"}</p>
              <p className="text-xs text-muted-foreground">
                Updated {new Date(page.updatedAt).toLocaleString()}
              </p>
            </button>
          </li>
        ))}
        {pages.length === 0 && (
          <li className="text-xs text-muted-foreground">No wiki pages yet.</li>
        )}
      </ul>
      {openPage && (
        <div
          className="space-y-2 rounded-[16px] border border-[#E5DED2] bg-white/80 p-3"
          data-testid="wiki-editor"
        >
          <Label htmlFor="wiki-title">Title</Label>
          <Input
            id="wiki-title"
            value={openPage.title}
            maxLength={200}
            readOnly={!canEdit}
            onChange={(e) => setOpenPage({ ...openPage, title: e.target.value })}
          />
          <Label htmlFor="wiki-body">Body</Label>
          <textarea
            id="wiki-body"
            className="min-h-[120px] w-full rounded-[10px] border border-[#E5DED2] bg-white px-3 py-2 text-sm"
            value={openPage.body}
            readOnly={!canEdit}
            onChange={(e) => setOpenPage({ ...openPage, body: e.target.value })}
          />
          <div className="flex items-center gap-2">
            {canEdit && (
              <Button
                size="sm"
                onClick={() => {
                  upsert({ ...openPage, updatedAt: Date.now() });
                  setOpenPage(null);
                }}
              >
                Save page
              </Button>
            )}
            {canEdit && openPage.title && (
              <Button variant="outline" size="sm" onClick={() => remove(openPage.id)}>
                <Trash2 className="mr-1 h-3 w-3" aria-hidden /> Delete
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setOpenPage(null)}>
              Close
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function IssuesPanel({ brain, activeOwnerId }: PanelProps) {
  const [loadedBrainId, setLoadedBrainId] = useState(brain.id);
  const [issues, setIssues] = useState<BrainIssue[]>(() => loadIssues(brain.id));
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftLabels, setDraftLabels] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const canEdit = canEditWiki(brain, activeOwnerId, brain.wikisRestrictedToOwner ?? true);

  if (loadedBrainId !== brain.id) {
    setLoadedBrainId(brain.id);
    setIssues(loadIssues(brain.id));
    setDraftTitle("");
    setDraftBody("");
    setDraftLabels([]);
    setBusyId(null);
  }

  const refresh = () => setIssues(loadIssues(brain.id));
  const toggleLabel = (label: string) =>
    setDraftLabels((previous) =>
      previous.includes(label) ? previous.filter((item) => item !== label) : [...previous, label],
    );

  return (
    <div className="space-y-3" data-testid="issues-panel">
      <div>
        <h4 className="text-sm font-semibold">Issues</h4>
        <p className="text-xs text-muted-foreground">
          {issues.filter((i) => i.status === "open").length} open. {LOCAL_LABEL}
        </p>
      </div>
      {canEdit && (
        <div className="space-y-2 rounded-[16px] border border-[#E5DED2] bg-white/80 p-3">
          <Label htmlFor="issue-title">New issue title</Label>
          <Input
            id="issue-title"
            value={draftTitle}
            maxLength={200}
            onChange={(e) => setDraftTitle(e.target.value)}
          />
          <Label htmlFor="issue-body">Details</Label>
          <textarea
            id="issue-body"
            className="min-h-[80px] w-full rounded-[10px] border border-[#E5DED2] bg-white px-3 py-2 text-sm"
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
          />
          <div className="flex flex-wrap gap-1">
            {ISSUE_LABELS.map((label) => (
              <button
                key={label}
                type="button"
                aria-pressed={draftLabels.includes(label)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs",
                  draftLabels.includes(label)
                    ? "border-[#B55736] bg-[#B55736] text-white"
                    : "border-[#E5DED2]",
                )}
                onClick={() => toggleLabel(label)}
              >
                {label}
              </button>
            ))}
          </div>
          <Button
            size="sm"
            disabled={!draftTitle.trim()}
            onClick={() => {
              saveIssue(brain.id, {
                id: crypto.randomUUID(),
                title: draftTitle.trim(),
                body: draftBody,
                labels: draftLabels,
                status: "open",
                createdAt: Date.now(),
                updatedAt: Date.now(),
              });
              setDraftTitle("");
              setDraftBody("");
              setDraftLabels([]);
              refresh();
            }}
          >
            <Plus className="mr-1 h-3 w-3" aria-hidden /> Open issue
          </Button>
        </div>
      )}
      <ul className="space-y-2">
        {issues.map((issue) => (
          <li key={issue.id} className="rounded-[10px] border border-[#E5DED2] px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium">{issue.title}</p>
                {issue.body && <p className="text-xs text-muted-foreground">{issue.body}</p>}
                <div className="mt-1 flex flex-wrap gap-1">
                  {issue.labels.map((label) => (
                    <span
                      key={label}
                      className="rounded-full border border-[#E5DED2] px-2 py-0.5 text-[11px]"
                    >
                      {label}
                    </span>
                  ))}
                  <span className="rounded-full border border-[#E5DED2] px-2 py-0.5 text-[11px]">
                    {issue.status}
                  </span>
                </div>
              </div>
              {canEdit && (
                <div className="flex gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-busy={busyId === issue.id}
                    disabled={busyId !== null}
                    onClick={() => {
                      setBusyId(issue.id);
                      try {
                        saveIssue(brain.id, {
                          ...issue,
                          status: issue.status === "open" ? "closed" : "open",
                          updatedAt: Date.now(),
                        });
                        refresh();
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    {issue.status === "open" ? "Close" : "Reopen"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Delete issue ${issue.title}`}
                    aria-busy={busyId === issue.id}
                    disabled={busyId !== null}
                    onClick={() => {
                      setBusyId(issue.id);
                      try {
                        deleteIssue(brain.id, issue.id);
                        refresh();
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    <Trash2 className="h-3 w-3" aria-hidden />
                  </Button>
                </div>
              )}
            </div>
          </li>
        ))}
        {issues.length === 0 && <li className="text-xs text-muted-foreground">No issues yet.</li>}
      </ul>
    </div>
  );
}

export function DiscussionsPanel({ brain }: PanelProps) {
  const [loadedBrainId, setLoadedBrainId] = useState(brain.id);
  const [threads, setThreads] = useState<DiscussionThread[]>(() => loadDiscussions(brain.id));
  const [openThread, setOpenThread] = useState<DiscussionThread | null>(null);
  const [reply, setReply] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");

  if (loadedBrainId !== brain.id) {
    setLoadedBrainId(brain.id);
    setThreads(loadDiscussions(brain.id));
    setOpenThread(null);
    setReply("");
    setNewTitle("");
    setNewBody("");
  }

  const refresh = () => {
    setThreads(loadDiscussions(brain.id));
  };
  const threadNow = useMemo(
    () => (openThread ? (threads.find((t) => t.id === openThread.id) ?? openThread) : null),
    [threads, openThread],
  );

  return (
    <div className="space-y-3" data-testid="discussions-panel">
      <div>
        <h4 className="text-sm font-semibold">Discussions</h4>
        <p className="text-xs text-muted-foreground">
          {threads.length} thread(s). {LOCAL_LABEL}
        </p>
      </div>
      <div className="space-y-2 rounded-[16px] border border-[#E5DED2] bg-white/80 p-3">
        <Label htmlFor="thread-title">Start a thread</Label>
        <Input
          id="thread-title"
          value={newTitle}
          maxLength={200}
          onChange={(e) => setNewTitle(e.target.value)}
        />
        <textarea
          className="min-h-[60px] w-full rounded-[10px] border border-[#E5DED2] bg-white px-3 py-2 text-sm"
          value={newBody}
          onChange={(e) => setNewBody(e.target.value)}
          placeholder="Message"
        />
        <Button
          size="sm"
          disabled={!newTitle.trim()}
          onClick={() => {
            const thread: DiscussionThread = {
              id: crypto.randomUUID(),
              title: newTitle.trim(),
              messages: newBody.trim()
                ? [
                    {
                      id: crypto.randomUUID(),
                      author: "You",
                      body: newBody.trim(),
                      createdAt: Date.now(),
                    },
                  ]
                : [],
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            saveDiscussion(brain.id, thread);
            setNewTitle("");
            setNewBody("");
            refresh();
          }}
        >
          <Plus className="mr-1 h-3 w-3" aria-hidden /> Post thread
        </Button>
      </div>
      <ul className="space-y-2">
        {threads.map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              className="w-full rounded-[10px] border border-[#E5DED2] px-3 py-2 text-left hover:bg-muted"
              onClick={() => setOpenThread(thread)}
            >
              <p className="text-sm font-medium">{thread.title}</p>
              <p className="text-xs text-muted-foreground">{thread.messages.length} message(s)</p>
            </button>
          </li>
        ))}
        {threads.length === 0 && (
          <li className="text-xs text-muted-foreground">No discussions yet.</li>
        )}
      </ul>
      {threadNow && (
        <div
          className="space-y-2 rounded-[16px] border border-[#E5DED2] bg-white/80 p-3"
          data-testid="thread-view"
        >
          <div className="flex items-center justify-between">
            <h5 className="text-sm font-semibold">{threadNow.title}</h5>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="sm"
                aria-label={`Delete thread ${threadNow.title}`}
                onClick={() => {
                  deleteDiscussion(brain.id, threadNow.id);
                  refresh();
                  setOpenThread(null);
                }}
              >
                <Trash2 className="h-3 w-3" aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Close thread"
                onClick={() => setOpenThread(null)}
              >
                <X className="h-3 w-3" aria-hidden />
              </Button>
            </div>
          </div>
          <ul className="space-y-1">
            {threadNow.messages.map((message: DiscussionMessage) => (
              <li key={message.id} className="rounded-[10px] bg-[#F5F1E8] px-3 py-2">
                <p className="text-xs font-medium">{message.author}</p>
                <p className="text-sm">{message.body}</p>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Input
              value={reply}
              placeholder="Add a message"
              onChange={(e) => setReply(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!reply.trim()}
              onClick={() => {
                const updated: DiscussionThread = {
                  ...threadNow,
                  messages: [
                    ...threadNow.messages,
                    {
                      id: crypto.randomUUID(),
                      author: "You",
                      body: reply.trim(),
                      createdAt: Date.now(),
                    },
                  ],
                  updatedAt: Date.now(),
                };
                saveDiscussion(brain.id, updated);
                setReply("");
                refresh();
                setOpenThread(updated);
              }}
            >
              Reply
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export const BRAIN_WORKSPACE_TABS = [
  { id: "wiki", label: "Wikis", enabledFlag: "wikisEnabled" as const },
  { id: "issues", label: "Issues", enabledFlag: "issuesEnabled" as const },
  { id: "discussions", label: "Discussions", enabledFlag: "discussionsEnabled" as const },
];
export const enabledTabs = (brain: Brain): typeof BRAIN_WORKSPACE_TABS =>
  emptyOr(
    BRAIN_WORKSPACE_TABS.filter((tab) => brain[tab.enabledFlag] !== false),
    BRAIN_WORKSPACE_TABS,
  );
