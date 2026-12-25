import { access, lstat, readdir, writeFile } from "node:fs/promises";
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

function parseFrameAncestors(raw) {
  if (raw === undefined || String(raw).trim() === "") return "'self'";
  const values = String(raw).split(",").map((v) => v.trim());
  if (values.some((v) => !v)) {
    throw new Error("Invalid CSP_FRAME_ANCESTORS: empty frame ancestor.");
  }
  const parsed = values.map((value) => {
    if (value === "'self'") return value;
    if (value.includes("*")) {
      throw new Error("Invalid CSP_FRAME_ANCESTORS: wildcard origins are not allowed.");
    }
    return requireHttpsOrigin(value, "CSP_FRAME_ANCESTORS");
  });
  return [...new Set(parsed)].join(" ");
}

const PRIVATE_ASSET_NAME = /^(?:\.env(?:\..*)?|\.dev\.vars.*|\.npmrc|\.wrangler|\.git|wrangler\..*)$/i;
const PRIVATE_ASSET_EXTENSION = /\.(?:pem|key|p12|pfx|crt|cer|p7b|p7c|p8|jks|keystore)$/i;

async function assertSafeAssetTree(directory, relative = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const childRelative = relative ? path.posix.join(relative, entry.name) : entry.name;
    const childPath = path.join(directory, entry.name);
    const details = await lstat(childPath);
    if (details.isSymbolicLink()) {
      throw new Error(`Cloudflare asset directory contains a symbolic link: ${childRelative}`);
    }
    if (PRIVATE_ASSET_NAME.test(entry.name) || PRIVATE_ASSET_EXTENSION.test(entry.name)) {
      throw new Error(`Cloudflare asset directory contains a private configuration or key file: ${childRelative}`);
    }
    if (details.isDirectory()) {
      await assertSafeAssetTree(childPath, childRelative);
    } else if (!details.isFile()) {
      throw new Error(`Cloudflare asset directory contains an unsupported filesystem entry: ${childRelative}`);
    }
  }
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
  const frameAncestors = parseFrameAncestors(env.CSP_FRAME_ANCESTORS);
  const distDetails = await lstat(distDir);
  if (distDetails.isSymbolicLink() || !distDetails.isDirectory()) {
    throw new Error("Cloudflare asset directory must be a real directory, not a symbolic link.");
  }
  await access(path.join(distDir, "index.html"));
  await access(path.join(distDir, "server.cjs"));
  await assertSafeAssetTree(distDir);

  // Vite and the existing Node build share dist/. Never expose the Node server
  // bundle, source maps, environment files, Wrangler config, or CJS/TS files.
  await writeFile(
    path.join(distDir, ".assetsignore"),
    [
      "server.cjs",
      "server.cjs.map",
      "*.cjs",
      "*.map",
      "*.ts",
      "*.tsx",
      ".env*",
      ".env.*",
      ".dev.vars*",
      ".npmrc",
      ".wrangler",
      ".git",
      "wrangler.*",
      "*.pem",
      "*.key",
      "*.p12",
      "*.pfx",
      "*.crt",
      "*.cer",
      "*.p7b",
      "*.p7c",
      "*.p8",
      "*.jks",
      "*.keystore",
    ].join("\n") + "\n",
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
    `frame-ancestors ${frameAncestors}`,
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
