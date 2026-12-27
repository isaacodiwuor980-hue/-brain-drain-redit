import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  // The app resolves imports through the "@" alias (see tsconfig + vite.config).
  // The test runner needed the same mapping: ANY test that imported a real
  // component failed with "Cannot find package '@/components/ui/button'",
  // which is why the suite only ever covered pure lib/ helpers.
  resolve: {
    alias: {
      "@/components": path.resolve(import.meta.dirname),
      "@": path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: "node",
    passWithNoTests: false,
    // PGlite WASM startup in migration/integration specs frequently exceeds
    // Vitest's 5s default on 2-core CI runners under parallel workers.
    testTimeout: 15_000,
    hookTimeout: 30_000,
    // tests/e2e holds Playwright specs (run via `npx playwright test`,
    // requires browser binaries) — never picked up by the vitest unit run.
    exclude: ["**/node_modules/**", "tests/e2e/**"],
  },
});
