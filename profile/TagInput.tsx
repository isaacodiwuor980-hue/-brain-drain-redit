import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { X } from "lucide-react";
import { normalizeMatchTag, MAX_MATCH_TAGS } from "@/lib/match-tags";

interface TagInputProps {
  id: string;
  label: string;
  hint?: string;
  placeholder?: string;
  values: string[];
  onChange: (values: string[]) => void;
  /** Curated suggestions shown by autocomplete; already normalized. */
  suggestions?: readonly string[];
  max?: number;
}

/**
 * Multi-tag chip input for the mutual-match fields (Offers / Needs /
 * Accessibility).
 *
 * Everything is normalized through `normalizeMatchTag` at add time, so what
 * the chip shows is byte-for-byte what the matcher will compare against —
 * the editor can never store a form the server would silently rewrite.
 * Autocomplete offers the curated vocabulary but custom tags are allowed:
 * the suggestions guide, they do not constrain.
 */
export function TagInput({
  id,
  label,
  hint,
  placeholder,
  values,
  onChange,
  suggestions = [],
  max = MAX_MATCH_TAGS,
}: TagInputProps) {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  const candidates = useMemo(() => {
    const query = draft.trim().toLowerCase();
    const selected = new Set(values);
    return suggestions
      .filter((tag) => !selected.has(tag))
      .filter((tag) => query.length === 0 || tag.includes(query))
      .slice(0, 6);
  }, [draft, suggestions, values]);

  const addTag = (raw: string) => {
    const tag = normalizeMatchTag(raw);
    if (tag === null) {
      setDraft("");
      return;
    }
    if (values.includes(tag) || values.length >= max) {
      setDraft("");
      return;
    }
    onChange([...values, tag]);
    setDraft("");
    inputRef.current?.focus();
  };

  const removeTag = (tag: string) => {
    onChange(values.filter((candidate) => candidate !== tag));
  };

  const atLimit = values.length >= max;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className="text-xs font-medium">
          {label}
        </Label>
        {hint ? (
          <span className="text-[11px] text-muted-foreground">
            {hint} · {values.length}/{max}
          </span>
        ) : null}
      </div>
      {values.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${label} selected`}>
          {values.map((tag) => (
            <li key={tag}>
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground">
                {tag}
                <button
                  type="button"
                  aria-label={`Remove ${tag}`}
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => removeTag(tag)}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="relative">
        <Input
          id={id}
          ref={inputRef}
          value={draft}
          disabled={atLimit}
          placeholder={atLimit ? `Limit of ${max} reached` : placeholder}
          autoComplete="off"
          onChange={(event) => {
            setDraft(event.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = null;
            }
            setOpen(true);
          }}
          onBlur={() => {
            // Let a suggestion click land before the list unmounts.
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
            }
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null;
              setOpen(false);
            }, 120);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              addTag(draft);
            } else if (event.key === "Backspace" && draft === "" && values.length > 0) {
              removeTag(values[values.length - 1]);
            }
          }}
        />
        {open && candidates.length > 0 && !atLimit ? (
          <ul
            role="listbox"
            aria-label={`${label} suggestions`}
            className="absolute z-10 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-md"
          >
            {candidates.map((tag) => (
              <li key={tag} role="option" aria-selected="false">
                <button
                  type="button"
                  // onMouseDown (not click): the input's onBlur fires first
                  // and would otherwise unmount the list before the click.
                  onMouseDown={(event) => {
                    event.preventDefault();
                    addTag(tag);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs hover:bg-muted"
                >
                  {tag}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {values.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">
          Press Enter to add. Suggestions are a starting point — custom tags work too.
        </p>
      ) : null}
    </div>
  );
}
