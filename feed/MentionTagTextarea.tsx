import { useId, useMemo, useRef, useState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { AtSign, Hash, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  cleanUsernameHandle,
  detectActiveTagTrigger,
  type ActiveTagTrigger,
} from "@/lib/tagging";
import { useMentionCandidates } from "@/hooks/use-mention-candidates";
import type { TaggedPersonRef } from "@/lib/types";

interface MentionTagTextareaProps
  extends Omit<React.ComponentProps<typeof Textarea>, "value" | "onChange"> {
  value: string;
  onChangeValue: (nextValue: string) => void;
  onMentionSelected?: (person: TaggedPersonRef) => void;
  onHashtagSelected?: (tag: string) => void;
  extraPeople?: TaggedPersonRef[];
  extraTags?: string[];
}

export function MentionTagTextarea({
  value,
  onChangeValue,
  onMentionSelected,
  onHashtagSelected,
  extraPeople = [],
  extraTags = [],
  className,
  onKeyDown,
  onClick,
  onKeyUp,
  ...rest
}: MentionTagTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [cursorPos, setCursorPos] = useState<number>(value.length);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();

  const trigger: ActiveTagTrigger | null = useMemo(
    () => detectActiveTagTrigger(value, cursorPos),
    [value, cursorPos],
  );

  const isOpenTrigger = trigger !== null && dismissedAt !== trigger.startIndex;

  const { people, tags, isSearchingUsers, canSearchRemoteDirectory } = useMentionCandidates({
    mentionQuery: isOpenTrigger && trigger.kind === "mention" ? trigger.query : "",
    tagQuery: isOpenTrigger && trigger.kind === "hashtag" ? trigger.query : "",
    extraPeople,
    extraTags,
  });

  const suggestionItems = useMemo(() => {
    if (!isOpenTrigger || !trigger) return [];
    if (trigger.kind === "mention") {
      return people.map((person) => ({
        key: `mention:${person.username}`,
        kind: "mention" as const,
        person,
        label: person.displayName,
        secondary: `@${person.username}`,
      }));
    }
    const items = tags.map((tag) => ({
      key: `tag:${tag}`,
      kind: "hashtag" as const,
      tag,
      label: `#${tag}`,
      secondary: "Hashtag",
    }));
    const trimmed = trigger.query.trim();
    if (
      trimmed &&
      !tags.some((t) => t.toLowerCase() === trimmed.toLowerCase())
    ) {
      items.push({
        key: `tag-create:${trimmed}`,
        kind: "hashtag" as const,
        tag: trimmed,
        label: `#${trimmed}`,
        secondary: "Use new tag",
      });
    }
    return items;
  }, [isOpenTrigger, trigger, people, tags]);

  const showPopover =
    isOpenTrigger &&
    trigger !== null &&
    (suggestionItems.length > 0 || isSearchingUsers || (trigger.kind === "mention" && !canSearchRemoteDirectory && trigger.query.length > 0));

  const applySelection = (item: (typeof suggestionItems)[number]) => {
    if (!trigger) return;
    const replacement =
      item.kind === "mention"
        ? `@${cleanUsernameHandle(item.person.username)} `
        : `#${item.tag} `;
    const nextValue =
      value.slice(0, trigger.startIndex) +
      replacement +
      value.slice(trigger.endIndex);
    const nextCursor = trigger.startIndex + replacement.length;
    onChangeValue(nextValue);
    if (item.kind === "mention") {
      onMentionSelected?.(item.person);
    } else {
      onHashtagSelected?.(item.tag);
    }
    setDismissedAt(null);
    setActiveIndex(0);
    setCursorPos(nextCursor);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const syncCursor = (target: HTMLTextAreaElement) => {
    const pos = target.selectionStart ?? target.value.length;
    setCursorPos(pos);
  };

  return (
    <div className="relative w-full">
      <Textarea
        ref={textareaRef}
        value={value}
        aria-autocomplete="list"
        aria-controls={showPopover ? listboxId : undefined}
        aria-expanded={showPopover || undefined}
        className={cn(className)}
        onChange={(e) => {
          setDismissedAt(null);
          setActiveIndex(0);
          onChangeValue(e.target.value);
          syncCursor(e.target);
        }}
        onClick={(e) => {
          syncCursor(e.currentTarget);
          onClick?.(e);
        }}
        onKeyUp={(e) => {
          syncCursor(e.currentTarget);
          onKeyUp?.(e);
        }}
        onKeyDown={(e) => {
          if (showPopover && suggestionItems.length > 0) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((prev) => (prev + 1) % suggestionItems.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((prev) => (prev - 1 + suggestionItems.length) % suggestionItems.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              const selected = suggestionItems[activeIndex] ?? suggestionItems[0];
              if (selected) {
                e.preventDefault();
                applySelection(selected);
                return;
              }
            }
            if (e.key === "Escape" && trigger) {
              e.preventDefault();
              setDismissedAt(trigger.startIndex);
              return;
            }
          }
          onKeyDown?.(e);
        }}
        {...rest}
      />

      {showPopover && trigger && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={trigger.kind === "mention" ? "Tag a person" : "Insert a hashtag"}
          className="absolute left-0 right-0 z-50 mt-1 max-h-52 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          {isSearchingUsers && (
            <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Searching people…</span>
            </div>
          )}

          {suggestionItems.map((item, idx) => (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              onMouseDown={(e) => {
                // Prevent textarea blur before selection completes.
                e.preventDefault();
                applySelection(item);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                idx === activeIndex
                  ? "bg-primary/10 text-foreground"
                  : "hover:bg-muted/60 text-foreground",
              )}
            >
              <span className="flex items-center gap-2 min-w-0">
                {item.kind === "mention" ? (
                  <AtSign className="h-3.5 w-3.5 shrink-0 text-primary" />
                ) : (
                  <Hash className="h-3.5 w-3.5 shrink-0 text-primary" />
                )}
                <span className="truncate font-medium">{item.label}</span>
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {item.secondary}
              </span>
            </button>
          ))}

          {trigger.kind === "mention" && !canSearchRemoteDirectory && suggestionItems.length === 0 && (
            <div className="px-2.5 py-1.5 text-xs text-muted-foreground">
              Type at least 3 characters after @ to search public profiles.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
