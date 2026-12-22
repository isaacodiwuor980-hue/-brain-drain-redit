import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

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
  plugins: [react(), tailwindcss()],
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
        // PERF (Vite 8 / Rolldown): use native codeSplitting groups rather than
        // deprecated Rollup manualChunks. Claim the React runtime before Radix
        // so ReactDOM cannot be duplicated in a lazy vendor chunk.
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
    // Keep hostname validation. Do not set allowedHosts:true: DNS rebinding can
    // otherwise expose source files to arbitrary websites. See the allowlist
    // above for the preview-domain exception.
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
    // preview.allowedHosts inherits the secure server default.
  },
});
