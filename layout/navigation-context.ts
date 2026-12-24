import { createContext, useCallback, useContext } from "react";
import { useLocation } from "wouter";

export type GatedNavigate = (href: string) => boolean | void;

/** AppShell provides the dirty-route-aware navigator to all routed children. */
export const AppNavigationContext = createContext<GatedNavigate | null>(null);

/**
 * Use the shell gate when present, with the original wouter behavior as a
 * fallback for isolated components and tests. A false result means cancelled.
 */
export function useAppNavigation(): (href: string) => boolean {
  const gatedNavigate = useContext(AppNavigationContext);
  const [, setLocation] = useLocation();
  return useCallback((href: string): boolean => {
    if (gatedNavigate) return gatedNavigate(href) !== false;
    setLocation(href);
    return true;
  }, [gatedNavigate, setLocation]);
}
