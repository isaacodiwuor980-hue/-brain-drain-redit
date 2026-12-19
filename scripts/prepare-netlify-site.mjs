import { access, copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();

function isTrue(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function resolveHttpsOrigin(value, variableName) {
  const raw = String(value ?? "").trim();
  if (!raw) throw new Error(`${variableName} is required for a cloud-enabled Netlify build.`);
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

function resolveApiOrigin(env) {
  if (isTrue(env.VITE_LOCAL_ONLY)) return null;
  const configured = String(env.VITE_API_BASE_URL ?? "").trim();
  // Empty means this Netlify origin serves /api through a Function.
  if (!configured) return null;
  return resolveHttpsOrigin(configured, "VITE_API_BASE_URL");
}

function resolveSupabaseAuthOrigin(env, localOnly) {
  const rawUrl = String(env.VITE_SUPABASE_URL ?? "").trim();
  const publishableKey = String(env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (localOnly && !rawUrl && !publishableKey) return null;
  const origin = resolveHttpsOrigin(rawUrl, "VITE_SUPABASE_URL");
  if (!publishableKey) {
    throw new Error("VITE_SUPABASE_PUBLISHABLE_KEY is required for Supabase Auth.");
  }
  return origin;
}

async function copyStaticFiles(sourceDir, publishDir, relative = "") {
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = path.posix.join(relative.split(path.sep).join("/"), entry.name);
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(publishDir, entry.name);

    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to publish a symbolic link: ${relativePath}`);
    }
    if (entry.isDirectory()) {
      await mkdir(targetPath, { recursive: true });
      await copyStaticFiles(sourcePath, targetPath, relativePath);
      continue;
    }
    if (!entry.isFile()) continue;

    const lower = entry.name.toLowerCase();
    if (
      lower === "server.cjs" ||
      lower.endsWith(".cjs") ||
      lower.endsWith(".map") ||
      lower.endsWith(".ts") ||
      lower.endsWith(".tsx") ||
      lower === ".assetsignore" ||
      lower.startsWith(".dev.vars") ||
      lower.startsWith("wrangler.")
    ) continue;
    if (lower === ".env" || lower.startsWith(".env.")) {
      throw new Error(`Refusing to publish environment file: ${relativePath}`);
    }
    await copyFile(sourcePath, targetPath);
  }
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
    return resolveHttpsOrigin(value, "CSP_FRAME_ANCESTORS");
  });
  return [...new Set(parsed)].join(" ");
}

function securityHeaders(apiOrigin, supabaseAuthOrigin, frameAncestors = "'self'") {
  const connect = ["'self'"];
  if (apiOrigin) connect.push(apiOrigin);
  if (supabaseAuthOrigin) connect.push(supabaseAuthOrigin);
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self' blob: data: https:",
    `connect-src ${connect.join(" ")}`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");

  return [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: SAMEORIGIN",
    "  Referrer-Policy: no-referrer",
    "  Strict-Transport-Security: max-age=31536000; includeSubDomains",
    `  Content-Security-Policy: ${csp}`,
    "  Cache-Control: no-cache, no-store, must-revalidate",
    "",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n");
}

export async function prepareNetlifySite({
  sourceDir = path.join(ROOT, "dist"),
  publishDir = path.join(ROOT, "dist-netlify"),
  env = process.env,
} = {}) {
  const localOnly = isTrue(env.VITE_LOCAL_ONLY);
  const apiOrigin = resolveApiOrigin(env);
  const supabaseAuthOrigin = resolveSupabaseAuthOrigin(env, localOnly);
  const frameAncestors = parseFrameAncestors(env.CSP_FRAME_ANCESTORS);
  const indexPath = path.join(sourceDir, "index.html");
  await access(indexPath);

  await rm(publishDir, { recursive: true, force: true });
  await mkdir(publishDir, { recursive: true });
  await copyStaticFiles(sourceDir, publishDir);

  const publishedIndex = path.join(publishDir, "index.html");
  await access(publishedIndex);

  await writeFile(path.join(publishDir, "_headers"), securityHeaders(apiOrigin, supabaseAuthOrigin, frameAncestors), "utf8");
  // Defence in depth: never allow a server bundle, source map, TS source, or config into the public directory.
  const verify = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await verify(fullPath);
      } else {
        const lower = entry.name.toLowerCase();
        if (
          lower === "server.cjs" ||
          lower.endsWith(".cjs") ||
          lower.endsWith(".map") ||
          lower.endsWith(".ts") ||
          lower.endsWith(".tsx") ||
          lower === ".assetsignore" ||
          lower.startsWith(".dev.vars") ||
          lower.startsWith("wrangler.")
        ) {
          throw new Error(`Private build artifact found in Netlify publish directory: ${path.relative(publishDir, fullPath)}`);
        }
      }
    }
  };
  await verify(publishDir);

  const apiMode = localOnly ? "local-only" : apiOrigin ? "external API" : "same-origin API";
  return { publishDir, apiOrigin, supabaseAuthOrigin, localOnly, apiMode };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const result = await prepareNetlifySite();
    process.stdout.write(
      `Prepared safe Netlify publish directory: ${result.publishDir} (mode: ${result.apiMode})\n`,
    );
  } catch (error) {
    process.stderr.write(`Netlify publish preparation failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
    process.exitCode = 1;
  }
}
