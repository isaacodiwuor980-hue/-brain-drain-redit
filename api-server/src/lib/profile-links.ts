import { z } from "zod";

/**
 * Profile links are rendered as browser hrefs. URL syntax validation alone
 * accepts executable or non-web schemes, so restrict persisted links to
 * HTTP(S) before they reach any client.
 */
export const ProfileLinkSchema = z
  .string()
  .trim()
  .url()
  .max(2000)
  .refine((value) => /^https?:\/\//i.test(value), "Profile links must use HTTP or HTTPS");
