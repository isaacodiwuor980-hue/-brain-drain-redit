import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { execSync } from "node:child_process";
import { resolveBuildVersion, stampBuildVersion } from "./lib/build-version.ts";

// L-2: stamp the `build-version` meta at build time instead of maintaining a
// hand-edited literal that goes stale. Commit identity: RENDER_GIT_COMMIT →
// COMMIT_REF → SOURCE_COMMIT → `git rev-parse --short HEAD` → "unknown".
function buildVersionPlugin(): Plugin {
  return {
    name: "mindspool-build-version",
    transformIndexHtml(html) {
      let gitSha: string | null;
      try {
        gitSha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
          .toString()
          .trim();
      } catch {
        gitSha = null;
      }
      return stampBuildVersion(html, resolveBuildVersion(process.env, gitSha));
    },
  };
}

const rawPort = process.env.PORT;

const port = rawPort ? Number(rawPort) : 3000;

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH || "/";

/**
 * Development/preview host allowlist.
 *
 * The default allowlist only covers localhost and IP addresses, which 403s the
 * hosted preview URL. `allowedHosts: true` is NOT an option: it disables the
 * Host check entirely and re-opens DNS-rebinding reads of source files.
 * Instead we allow the platform's preview domain (only *.e2b.app subdomains,
 * which the platform owns) plus any extra hosts supplied explicitly through
 * ALLOWED_DEV_HOSTS, and nothing else.
 */
const allowedDevHosts = [".e2b.app", ...(process.env.ALLOWED_DEV_HOSTS ?? "").split(",")]
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  base: basePath,
  plugins: [
    react(),
    tailwindcss(),
    buildVersionPlugin(),
  ],
  resolve: {
    alias: {
      "@/components": path.resolve(import.meta.dirname),
      "@": path.resolve(import.meta.dirname),
    },
    dedupe: ["react", "react-dom"],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
    // es2020: widen runtime support to older Android WebView / Samsung
    // Internet builds (Chrome 80+, Safari 13.1+) without giving up modern
    // syntax. The Vite default target skips devices the product cares about.
    target: "es2020",
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      output: {
        // PERF (Vite 8 / Rolldown): chunk grouping uses the native
        // `codeSplitting.groups` (renamed from `advancedChunks`, which the
        // build warns is deprecated). Verified history: the emulated
        // `manualChunks` LEAKED react + react-dom into the `radix-lazy`
        // chunk (a second React runtime shipped to clients) because ReactDOM
        // entered an earlier group before the vendor rule matched. Native
        // groups are evaluated in order and only on modules not already
        // claimed, so listing the React runtime FIRST makes the vendor chunk
        // authoritative. Claiming React before Radix keeps ReactDOM out of a
        // lazy vendor chunk. The old `manualChunks` fallback was removed in
        // the 2026-12-18 conflict cleanup: Rolldown ignored it outright and
        // its presence only produced warnings implying two competing strategies.
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store)[\\/]/,
              priority: 100,
            },
            {
              name: "tanstack",
              test: /node_modules[\\/]@tanstack[\\/]/,
              priority: 70,
            },
            {
              name: "wouter",
              test: /node_modules[\\/]wouter[\\/]/,
              priority: 60,
            },
            {
              name: "date-fns",
              test: /node_modules[\\/]date-fns[\\/]/,
              priority: 50,
            },
            // radix-shell: primitives the app shell renders immediately
            // (tooltip/dialog/dropdown/label/toast). Split so the big entry
            // chunk stays small AND these vendor bytes stay cached across
            // deploys (only the app chunk changes).
            {
              name: "radix-shell",
              test: (id: string) =>
                /node_modules[\\/]@radix-ui[\\/](react-(tooltip|alert-dialog|dialog|dropdown-menu|label|toast))[\\/]/.test(
                  id,
                ),
              priority: 40,
            },
            {
              name: "radix-lazy",
              test: /node_modules[\\/]@radix-ui[\\/]/,
              priority: 30,
            },
          ],
        },
      },
    },
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    // Keep hostname validation. Do not set allowedHosts:true — DNS rebinding
    // can otherwise expose source files to arbitrary websites. See the
    // allowlist above for the preview-domain exception.
    allowedHosts: allowedDevHosts,
    hmr: process.env.DISABLE_HMR !== "true",
    watch: process.env.DISABLE_HMR === "true" ? null : {},
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    // Same scoped preview-host allowlist as `server` above.
    allowedHosts: [".e2b.app"],
  },
});
