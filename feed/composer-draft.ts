/**
 * Composer draft autosave — LOCAL ONLY (audit experiment E3).
 *
 * Drafts persist to localStorage under a `mindspool-local-` key and are
 * labelled local in the UI (AGENTS.md: offline/local state must be labelled
 * local). Nothing is ever sent to a server (telemetry/draft ingestion is
 * deliberately paused — see /api/events). Media blobs and note attachments
 * are NEVER stored: only bounded text fields, with omitted-attachment counts
 * recorded so the resume UI can say so honestly.
 */
export interface SavedQuestionTarget {
  id: string;
  title: string;
  details?: string;
  authorName?: string;
  communityId?: string;
  communityName?: string;
  createdAt?: number;
  answerCount?: number;
}

export interface ComposerDraftFields {
  postType: string;
  content: string;
  title: string;
  tags: string[];
  tagInput: string;
  details: string;
  audience: string;
  communityId: string;
  brainId: string | null;
  question: SavedQuestionTarget | null;
  editPolicy: string;
  depositType: string;
  depositFields: Record<string, string>;
  isEventMode: boolean;
  eventTitle: string;
  eventDate: string;
  eventTime: string;
  eventLocation: string;
}

export interface StoredComposerDraft {
  savedAt: number;
  fields: ComposerDraftFields;
  omitted: { media: number; noteAttachments: number };
}

export const COMPOSER_DRAFT_KEY = "mindspool-local-composer-draft";
const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 20_000;

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function bounded(value: string): string {
  return value.slice(0, MAX_TEXT);
}

export function draftHasTextContent(fields: ComposerDraftFields): boolean {
  return (
    fields.content.trim() !== "" ||
    fields.title.trim() !== "" ||
    fields.details.trim() !== "" ||
    fields.tags.length > 0 ||
    fields.tagInput.trim() !== "" ||
    fields.eventTitle.trim() !== "" ||
    fields.eventDate !== "" ||
    fields.eventTime !== "" ||
    fields.eventLocation.trim() !== "" ||
    Object.values(fields.depositFields).some((v) => v.trim() !== "") ||
    fields.communityId !== "" ||
    fields.brainId !== null ||
    fields.question !== null
  );
}

export function saveComposerDraft(
  fields: ComposerDraftFields,
  omitted: { media: number; noteAttachments: number },
  storage: DraftStorage = window.localStorage,
  now = Date.now(),
): void {
  const draft: StoredComposerDraft = {
    savedAt: now,
    omitted: {
      media: Math.max(0, omitted.media),
      noteAttachments: Math.max(0, omitted.noteAttachments),
    },
    fields: {
      ...fields,
      content: bounded(fields.content),
      title: bounded(fields.title),
      details: bounded(fields.details),
      tagInput: bounded(fields.tagInput),
      eventTitle: bounded(fields.eventTitle),
      eventLocation: bounded(fields.eventLocation),
      tags: fields.tags.slice(0, 20),
      question: fields.question
        ? {
            ...fields.question,
            id: fields.question.id.slice(0, 64),
            title: bounded(fields.question.title ?? ""),
          }
        : null,
      depositFields: Object.fromEntries(
        Object.entries(fields.depositFields).map(([k, v]) => [k.slice(0, 64), bounded(v)]),
      ),
    },
  };
  try {
    storage.setItem(COMPOSER_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Quota/unavailable: autosave must never break composing.
  }
}

export function loadComposerDraft(
  storage: DraftStorage = window.localStorage,
  now = Date.now(),
): StoredComposerDraft | null {
  try {
    const raw = storage.getItem(COMPOSER_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredComposerDraft;
    if (!parsed || typeof parsed.savedAt !== "number" || !parsed.fields) {
      storage.removeItem(COMPOSER_DRAFT_KEY);
      return null;
    }
    if (now - parsed.savedAt > DRAFT_TTL_MS) {
      storage.removeItem(COMPOSER_DRAFT_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearComposerDraft(storage: DraftStorage = window.localStorage): void {
  try {
    storage.removeItem(COMPOSER_DRAFT_KEY);
  } catch {
    // ignore
  }
}
