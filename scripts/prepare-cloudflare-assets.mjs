import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function isTrue(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function requireHttpsOrigin(value, variableName) {
  const raw = String(value ?? "").trim();
  if (!raw) throw new Error(`${variableName} is required for a Cloudflare build.`);

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${variableName} must be an absolute HTTPS origin.`);
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${variableName} must be an HTTPS origin without credentials, path, query or fragment.`);
  }
  return url.origin;
}

export async function prepareCloudflareAssets({
  distDir = path.join(ROOT, "dist"),
  env = process.env,
} = {}) {
  if (isTrue(env.VITE_LOCAL_ONLY)) {
    throw new Error("Cloudflare builds must not use VITE_LOCAL_ONLY=true.");
  }
  if (String(env.VITE_API_BASE_URL ?? "").trim()) {
    throw new Error("Cloudflare must use the same-origin /api Worker; clear VITE_API_BASE_URL.");
  }
  if (!String(env.VITE_SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_ANON_KEY ?? "").trim()) {
    throw new Error("VITE_SUPABASE_PUBLISHABLE_KEY (or VITE_SUPABASE_ANON_KEY) is required.");
  }

  const supabaseOrigin = requireHttpsOrigin(env.VITE_SUPABASE_URL, "VITE_SUPABASE_URL");
  await access(path.join(distDir, "index.html"));
  await access(path.join(distDir, "server.cjs"));

  // Vite and the existing Node build share dist/. Never expose the Node server
  // bundle, source maps, or other CJS files through the public asset binding.
  await writeFile(
    path.join(distDir, ".assetsignore"),
    ["server.cjs", "server.cjs.map", "*.cjs", "*.map"].join("\n") + "\n",
    "utf8",
  );

  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self' blob: data: https:",
    `connect-src 'self' ${supabaseOrigin}`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");

  const headers = [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: SAMEORIGIN",
    "  Referrer-Policy: no-referrer",
    "  Strict-Transport-Security: max-age=31536000; includeSubDomains",
    `  Content-Security-Policy: ${csp}`,
    "",
    "/",
    "  Cache-Control: no-cache, no-store, must-revalidate",
    "",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n");

  await writeFile(path.join(distDir, "_headers"), headers, "utf8");
  return { distDir, supabaseOrigin };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const result = await prepareCloudflareAssets();
    process.stdout.write(
      `Prepared Cloudflare static assets in ${result.distDir}; Supabase origin: ${result.supabaseOrigin}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `Cloudflare asset preparation failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
    );
    process.exitCode = 1;
  }
}
