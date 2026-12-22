/**
 * Shared matching for navigation highlighting, including nested routes.
 *
 * Some surfaces live under their own top-level path while belonging to a primary
 * destination in the navigation (the Circle page at `/circles/:id` is part of
 * Circles). `NAV_ALIASES` records those without teaching every caller a special
 * case.
 */
export const NAV_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "/community": ["/circles"],
};

export function isNavActive(href: string, location: string): boolean {
  const path = location.split(/[?#]/, 1)[0];
  if (href === "/") return path === "/" || path === "";
  if (path === href || path.startsWith(`${href}/`)) return true;
  return (NAV_ALIASES[href] ?? []).some((alias) => path === alias || path.startsWith(`${alias}/`));
}
