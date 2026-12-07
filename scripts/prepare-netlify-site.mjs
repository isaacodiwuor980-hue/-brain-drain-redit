import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();

function isTrue(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function resolveApiOrigin(env) {
  if (isTrue(env.VITE_LOCAL_ONLY)) return null;
  const value = String(env.VITE_API_BASE_URL ?? "").trim();
  if (!value) {
    throw new Error(
      "Netlify static builds require VITE_API_BASE_URL to point to the separately deployed Express API. " +
      "Set VITE_LOCAL_ONLY=true only for an intentionally offline/demo deployment.",
    );
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("VITE_API_BASE_URL must be an absolute HTTPS origin.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("VITE_API_BASE_URL must be an HTTPS origin without credentials, path, query or fragment.");
  }
  return url.origin;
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
    if (lower === "server.cjs" || lower.endsWith(".cjs") || lower.endsWith(".map")) continue;
    if (lower === ".env" || lower.startsWith(".env.")) {
      throw new Error(`Refusing to publish environment file: ${relativePath}`);
    }
    await copyFile(sourcePath, targetPath);
  }
}

function securityHeaders(apiOrigin, firebaseAuthOrigin) {
  const connect = [
    "'self'",
    "https://firestore.googleapis.com",
    "https://identitytoolkit.googleapis.com",
    "https://securetoken.googleapis.com",
    "https://apis.google.com",
    "https://www.googleapis.com",
    "https://accounts.google.com",
    firebaseAuthOrigin,
  ];
  if (apiOrigin) connect.push(apiOrigin);
  const csp = [
    "default-src 'self'",
    "script-src 'self' https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self' blob: data: https:",
    `connect-src ${connect.join(" ")}`,
    `frame-src 'self' ${firebaseAuthOrigin} https://accounts.google.com`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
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
  const apiOrigin = resolveApiOrigin(env);
  const firebaseConfigPath = path.join(ROOT, "firebase-applet-config.json");
  const firebaseConfig = JSON.parse(await readFile(firebaseConfigPath, "utf8"));
  const authDomain = typeof firebaseConfig.authDomain === "string" ? firebaseConfig.authDomain.trim() : "";
  let firebaseAuthOrigin;
  try {
    const authUrl = new URL(`https://${authDomain}`);
    if (!authDomain || authUrl.protocol !== "https:" || authUrl.host !== authDomain || authUrl.pathname !== "/") {
      throw new Error("Invalid Firebase auth domain.");
    }
    firebaseAuthOrigin = authUrl.origin;
  } catch {
    throw new Error("firebase-applet-config.json must contain a valid HTTPS authDomain.");
  }
  const indexPath = path.join(sourceDir, "index.html");
  await readFile(indexPath, "utf8");

  await rm(publishDir, { recursive: true, force: true });
  await mkdir(publishDir, { recursive: true });
  await copyStaticFiles(sourceDir, publishDir);

  const publishedIndex = path.join(publishDir, "index.html");
  await readFile(publishedIndex, "utf8");

  await writeFile(path.join(publishDir, "_headers"), securityHeaders(apiOrigin, firebaseAuthOrigin), "utf8");
  await writeFile(
    path.join(publishDir, "api-not-hosted.json"),
    JSON.stringify({
      error: "This Netlify site serves the web application only. The API must be hosted separately.",
      code: "API_BACKEND_NOT_HOSTED",
    }),
    "utf8",
  );

  // Defence in depth: never allow a server bundle or source map into the public directory.
  const verify = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await verify(fullPath);
      } else if (entry.name.toLowerCase() === "server.cjs" || entry.name.toLowerCase().endsWith(".cjs") || entry.name.toLowerCase().endsWith(".map")) {
        throw new Error(`Private build artifact found in Netlify publish directory: ${path.relative(publishDir, fullPath)}`);
      }
    }
  };
  await verify(publishDir);

  return { publishDir, apiOrigin, localOnly: !apiOrigin };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const result = await prepareNetlifySite();
    process.stdout.write(
      `Prepared safe Netlify publish directory: ${result.publishDir} (mode: ${result.localOnly ? "local-only" : "external API"})\\n`,
    );
  } catch (error) {
    process.stderr.write(`Netlify publish preparation failed: ${error instanceof Error ? error.message : "unknown error"}\\n`);
    process.exitCode = 1;
  }
}
