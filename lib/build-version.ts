/**
 * Build-version stamping for the `build-version` meta tag (audit finding L-2).
 *
 * The meta is a support/debug affordance ("if you see this in the HTML source,
 * you have the latest build") but was a hand-maintained literal that went stale.
 * Stamp it at build time from the best available commit identity:
 *   RENDER_GIT_COMMIT → COMMIT_REF → SOURCE_COMMIT → `git rev-parse --short
 *   HEAD` → "unknown". The date prefix is the build date (UTC), overridable
 *   via BUILD_DATE for reproducible builds.
 */
export type BuildVersionEnv = Record<string, string | undefined>;

export function resolveBuildVersion(env: BuildVersionEnv, gitSha?: string | null): string {
  const sha = env.RENDER_GIT_COMMIT || env.COMMIT_REF || env.SOURCE_COMMIT || gitSha || undefined;
  const date = env.BUILD_DATE || new Date().toISOString().slice(0, 10);
  return sha ? `${date}-${sha.slice(0, 12)}` : `${date}-unknown`;
}

export function stampBuildVersion(html: string, version: string): string {
  return html.replace(/(<meta name="build-version" content=")[^"]*(")/, `$1${version}$2`);
}
