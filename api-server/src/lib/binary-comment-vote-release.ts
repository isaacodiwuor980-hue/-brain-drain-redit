/**
 * Independent source-owned release interlock for binary comment voting.
 *
 * Keep false until the centralized post/comment visibility, block, audience,
 * circle-membership and moderation authorization primitive is implemented
 * and verified against connected Supabase with two authenticated accounts.
 * Environment variables and database feature flags cannot override this gate.
 */
export const BINARY_COMMENT_VOTE_RELEASE_APPROVED = false;
