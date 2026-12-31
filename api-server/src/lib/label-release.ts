/**
 * Source-owned interlocks, default off. No environment variable or database
 * row can override them; flip only in a reviewed change.
 */
export const COORDINATION_SCAN_RELEASE_APPROVED = false;
export const PUBLIC_LABELS_RELEASE_APPROVED = false;
export const COMMENT_SOURCE_VOTE_RELEASE_APPROVED = false;
export const KNOWLEDGE_CALLS_RELEASE_APPROVED = false;
