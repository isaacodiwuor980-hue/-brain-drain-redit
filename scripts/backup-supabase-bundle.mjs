#!/usr/bin/env node
/**
 * Full Supabase bundle backup orchestrator (W6):
 *   1. Encrypted PostgreSQL logical backup (via scripts/backup-supabase.sh + age)
 *   2. Paginated recursive export + age-encrypted tar archive of Storage objects
 *      with per-object SHA-256 checksums (zero unencrypted media left on disk)
 *   3. Sanitized non-secret Auth & Storage bucket posture snapshot
 *   4. Mode-0600 bundle-manifest.json recording integrity digests
 *
 * This script is read-only against the source project. Restore must still be
 * rehearsed and verified separately against an isolated target using
 * scripts/verify-supabase-restore.mjs.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PG_BACKUP_SCRIPT = path.join(ROOT, "scripts", "backup-supabase.sh");
const STORAGE_PAGE_LIMIT = 100;

const AUTH_SAFE_TOP_LEVEL_KEYS = new Set([
  "external",
  "disable_signup",
  "mailer_autoconfirm",
  "phone_autoconfirm",
  "sms_autoconfirm",
  "saml_enabled",
  "mfa_enabled",
  "password_hibp_enabled",
  "site_url",
  "uri_allow_list",
  "jwt_exp",
  "refresh_token_rotation_enabled",
  "security_refresh_token_reuse_interval",
]);

function sha256Buffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

function requireHttpsOrigin(raw, name) {
  const value = String(raw ?? "").trim();
  if (!value) throw new Error(`${name} is required`);
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error(`${name} must be an HTTPS origin without embedded credentials`);
  }
  return parsed.origin;
}

const SECRET_KEY_PATTERN = /(secret|pass|token|key|smtp|hook|private)/i;

export function sanitizeAuthSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Auth settings response must be a JSON object");
  }
  const sanitized = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!AUTH_SAFE_TOP_LEVEL_KEYS.has(key)) continue;
    if (key !== "password_hibp_enabled" && key !== "refresh_token_rotation_enabled" && key !== "security_refresh_token_reuse_interval" && SECRET_KEY_PATTERN.test(key)) {
      continue;
    }
    if (key === "external" && value && typeof value === "object" && !Array.isArray(value)) {
      const externalSafe = {};
      for (const [provider, enabled] of Object.entries(value)) {
        if (typeof enabled === "boolean") externalSafe[provider] = enabled;
      }
      sanitized.external = externalSafe;
    } else if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function assertSafeStoragePath(objectPath) {
  if (
    typeof objectPath !== "string" ||
    objectPath.length === 0 ||
    objectPath.includes("\0") ||
    objectPath.startsWith("/") ||
    objectPath.includes("\\")
  ) {
    throw new Error(`Unsafe storage object path: ${String(objectPath)}`);
  }
  const segments = objectPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new Error(`Invalid storage object path segments: ${objectPath}`);
  }
}

export async function listBucketObjectsRecursively(bucketId, { fetchImpl, supabaseOrigin, serviceKey }) {
  const results = [];
  const prefixes = [""];

  while (prefixes.length > 0) {
    const prefix = prefixes.shift();
    let offset = 0;

    while (true) {
      const response = await fetchImpl(
        `${supabaseOrigin}/storage/v1/object/list/${encodeURIComponent(bucketId)}`,
        {
          method: "POST",
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            prefix,
            limit: STORAGE_PAGE_LIMIT,
            offset,
            sortBy: { column: "name", order: "asc" },
          }),
        },
      );
      if (!response.ok) {
        throw new Error(
          `Storage list failed for bucket "${bucketId}" prefix "${prefix}" (status=${response.status})`,
        );
      }

      const entries = await response.json();
      if (!Array.isArray(entries)) {
        throw new Error(`Unexpected Storage list payload for bucket "${bucketId}"`);
      }

      for (const entry of entries) {
        if (!entry || typeof entry.name !== "string" || !entry.name) continue;
        const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.id === null || entry.id === undefined) {
          prefixes.push(fullPath);
        } else {
          assertSafeStoragePath(fullPath);
          results.push(fullPath);
        }
      }

      if (entries.length < STORAGE_PAGE_LIMIT) break;
      offset += STORAGE_PAGE_LIMIT;
    }
  }

  return [...new Set(results)].sort();
}

export async function createSupabaseBackupBundle({
  backupRoot = path.join(ROOT, "backups"),
  env = process.env,
  fetchImpl = fetch,
  timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z"),
} = {}) {
  const ageRecipient = String(env.BACKUP_AGE_RECIPIENT ?? "").trim();
  const dbUrl = String(env.SUPABASE_DB_URL ?? "").trim();
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const supabaseOrigin = requireHttpsOrigin(env.SUPABASE_URL, "SUPABASE_URL");

  if (!ageRecipient) {
    throw new Error("BACKUP_AGE_RECIPIENT is required; unencrypted bundle backups are disabled");
  }
  if (!dbUrl) throw new Error("SUPABASE_DB_URL is required");
  if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");

  mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  chmodSync(backupRoot, 0o700);

  const bundleDir = path.join(backupRoot, `bundle-${timestamp}`);
  if (existsSync(bundleDir)) {
    throw new Error(`Refusing to overwrite existing backup bundle: ${bundleDir}`);
  }
  mkdirSync(bundleDir, { mode: 0o700 });
  chmodSync(bundleDir, 0o700);

  const pgResult = spawnSync("bash", [PG_BACKUP_SCRIPT], {
    encoding: "utf8",
    env: {
      ...env,
      BACKUP_DIR: bundleDir,
      BACKUP_AGE_RECIPIENT: ageRecipient,
      SUPABASE_DB_URL: dbUrl,
    },
  });
  if (pgResult.status !== 0) {
    throw new Error(
      `PostgreSQL backup step failed (exit=${pgResult.status}): ${pgResult.stderr || pgResult.stdout}`,
    );
  }

  const dumpFiles = readdirSync(bundleDir).filter((name) => name.endsWith(".dump.age"));
  if (dumpFiles.length !== 1) {
    throw new Error(`Expected exactly 1 encrypted .dump.age archive in ${bundleDir}, found ${dumpFiles.length}`);
  }
  const pgArchiveName = dumpFiles[0];
  const pgArchivePath = path.join(bundleDir, pgArchiveName);

  const bucketsRes = await fetchImpl(`${supabaseOrigin}/storage/v1/bucket`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
  });
  if (!bucketsRes.ok) {
    throw new Error(`Storage bucket list failed (status=${bucketsRes.status})`);
  }
  const rawBuckets = await bucketsRes.json();
  if (!Array.isArray(rawBuckets)) {
    throw new Error("Unexpected Storage bucket list response");
  }

  const buckets = rawBuckets.map((bucket) => ({
    id: String(bucket.id),
    name: String(bucket.name ?? bucket.id),
    public: Boolean(bucket.public),
    file_size_limit: bucket.file_size_limit ?? null,
    allowed_mime_types: Array.isArray(bucket.allowed_mime_types) ? bucket.allowed_mime_types : null,
  }));

  const stagingDir = mkdtempSync(path.join(tmpdir(), "mindspool-storage-stage-"));
  chmodSync(stagingDir, 0o700);
  const storageArchiveName = "storage-objects.tar.age";
  const storageArchivePath = path.join(bundleDir, storageArchiveName);
  const objectRecords = [];

  try {
    const storageRoot = path.join(stagingDir, "storage");
    mkdirSync(storageRoot, { recursive: true, mode: 0o700 });

    for (const bucket of buckets) {
      const bucketDir = path.join(storageRoot, bucket.id);
      mkdirSync(bucketDir, { recursive: true, mode: 0o700 });
      const paths = await listBucketObjectsRecursively(bucket.id, {
        fetchImpl,
        supabaseOrigin,
        serviceKey,
      });

      for (const objectPath of paths) {
        const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/");
        const objectRes = await fetchImpl(
          `${supabaseOrigin}/storage/v1/object/authenticated/${encodeURIComponent(bucket.id)}/${encodedPath}`,
          {
            headers: {
              apikey: serviceKey,
              Authorization: `Bearer ${serviceKey}`,
            },
          },
        );
        if (!objectRes.ok) {
          throw new Error(
            `Storage object download failed for ${bucket.id}/${objectPath} (status=${objectRes.status})`,
          );
        }
        const bytes = Buffer.from(await objectRes.arrayBuffer());
        const targetPath = path.resolve(bucketDir, objectPath);
        if (!targetPath.startsWith(`${path.resolve(bucketDir)}${path.sep}`)) {
          throw new Error(`Resolved storage path escapes bucket root: ${objectPath}`);
        }
        mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
        writeFileSync(targetPath, bytes, { mode: 0o600 });

        objectRecords.push({
          bucket: bucket.id,
          path: objectPath,
          sizeBytes: bytes.length,
          sha256: sha256Buffer(bytes),
        });
      }
    }

    const tarOutPath = path.join(stagingDir, "storage-objects.tar");
    const tarResult = spawnSync("tar", ["-cf", tarOutPath, "-C", stagingDir, "storage"], {
      encoding: "utf8",
      env,
    });
    if (tarResult.status !== 0) {
      throw new Error(
        `tar failed while archiving Storage objects: ${tarResult.stderr || tarResult.error?.message || "unknown error"}`,
      );
    }

    const ageResult = spawnSync(
      "age",
      ["--recipient", ageRecipient, "--output", storageArchivePath, tarOutPath],
      { encoding: "utf8", env },
    );
    if (ageResult.status !== 0) {
      throw new Error(
        `age encryption failed for Storage objects: ${ageResult.stderr || ageResult.error?.message || "unknown error"}`,
      );
    }
    chmodSync(storageArchivePath, 0o600);
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }

  const authRes = await fetchImpl(`${supabaseOrigin}/auth/v1/settings`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
  });
  if (!authRes.ok) {
    throw new Error(`Auth settings fetch failed (status=${authRes.status})`);
  }
  const authSettings = sanitizeAuthSettings(await authRes.json());
  const authConfigName = "auth-config.json";
  const authConfigPath = path.join(bundleDir, authConfigName);
  writeFileSync(authConfigPath, `${JSON.stringify(authSettings, null, 2)}\n`, { mode: 0o600 });
  chmodSync(authConfigPath, 0o600);

  const manifest = {
    bundleVersion: 1,
    createdAt: new Date().toISOString(),
    supabaseOrigin,
    postgresArchive: {
      filename: pgArchiveName,
      sizeBytes: statSync(pgArchivePath).size,
      sha256: sha256File(pgArchivePath),
    },
    storageArchive: {
      filename: storageArchiveName,
      sizeBytes: statSync(storageArchivePath).size,
      sha256: sha256File(storageArchivePath),
    },
    authConfig: {
      filename: authConfigName,
      sha256: sha256File(authConfigPath),
    },
    buckets,
    objects: objectRecords,
  };

  const manifestPath = path.join(bundleDir, "bundle-manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  chmodSync(manifestPath, 0o600);

  return { bundleDir, manifestPath, manifest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createSupabaseBackupBundle()
    .then(({ bundleDir, manifest }) => {
      process.stdout.write(
        `Encrypted full Supabase backup bundle created at ${bundleDir} (${manifest.objects.length} Storage objects, ${manifest.buckets.length} buckets).\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(
        `Supabase backup bundle failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
