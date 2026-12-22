import { useEffect, useState } from "react";

/**
 * Return `value` only after it has been stable for `delayMs`.
 *
 * Used by the people search so typing a username fires one request instead of
 * one per keystroke (the hook previously promised debouncing in a comment but
 * had none). The timer is cleared on change and on unmount, so an unmounted
 * component never receives a late value.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
