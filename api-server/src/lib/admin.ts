/** Same rule as expert review: a verified email listed in ADMIN_EMAILS. */
export function isAdminAuth(auth: { email?: string; emailVerified?: boolean } | undefined): boolean {
  if (!auth?.email || auth.emailVerified !== true) return false;
  const admins = (process.env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return admins.includes(auth.email.toLowerCase());
}
