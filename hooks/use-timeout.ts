import { useCallback, useEffect, useRef } from "react";

/**
 * One-shot timer bound to a component's lifetime (F12).
 *
 * Several surfaces used a bare `setTimeout` inside a click handler to clear a
 * "copied" flag, close a modal or reset a success screen. None of them cleared
 * the timer on unmount, so the callback could fire after the component was
 * gone (React no-op warning in dev, and a stale callback holding state in
 * memory). `schedule` cancels any timer already pending and the hook always
 * clears the pending timer on unmount.
 */
export function useTimeout() {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const schedule = useCallback(
    (callback: () => void, delayMs: number) => {
      cancel();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        callback();
      }, delayMs);
    },
    [cancel],
  );

  useEffect(() => cancel, [cancel]);

  return { schedule, cancel };
}
