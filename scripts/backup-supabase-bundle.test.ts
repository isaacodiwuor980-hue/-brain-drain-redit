import { createHash } from "node:crypto";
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
import { afterEach, describe, expect, it } from "vitest";
import { createSupabaseBackupBundle, sanitizeAuthSettings } from "./backup-supabase-bundle.mjs";

const tempDirs: string[] = [];

function makeMockToolset() {
  const root = mkdtempSync(path.join(tmpdir(), "mindspool-bundle-test-"));
  tempDirs.push(root);
  const bin = path.join(root, "bin");
  mkdirSync(bin);

  writeFileSync(
    path.join(bin, "pg_dump"),
    `#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  case "$arg" in --file=*) output="\${arg#--file=}" ;; esac
done
printf 'pg-custom-archive-bytes' > "$output"
`,
  );
  writeFileSync(
    path.join(bin, "pg_restore"),
    `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == "--list" && -s "$2" ]]
`,
  );
  writeFileSync(
    path.join(bin, "age"),
    `#!/usr/bin/env bash
set -euo pipefail
output=""
input=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --recipient) shift ;;
    --output) shift; output="$1" ;;
    *) input="$1" ;;
  esac
  shift
done
printf 'AGE-BUNDLE-CIPHERTEXT\\n' > "$output"
cat "$input" >> "$output"
`,
  );
  for (const name of ["pg_dump", "pg_restore", "age"]) chmodSync(path.join(bin, name), 0o755);
  return { root, bin };
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("full Supabase backup bundle (W6)", () => {
  it("strips secrets and unknown fields from Auth configuration snapshots", () => {
    const clean = sanitizeAuthSettings({
      disable_signup: false,
      password_hibp_enabled: true,
      mailer_autoconfirm: false,
      smtp_pass: "super-secret-smtp-password",
      jwt_secret: "super-secret-jwt",
      external: {
        email: true,
        google: false,
        google_secret: "must-strip",
      },
    });
    expect(clean).toEqual({
      disable_signup: false,
      password_hibp_enabled: true,
      mailer_autoconfirm: false,
      external: { email: true, google: false },
    });
    expect(JSON.stringify(clean)).not.toContain("super-secret");
    expect(JSON.stringify(clean)).not.toContain("must-strip");
  });

  it("encrypts Postgres + recursive Storage objects with zero plaintext media remaining on disk", async () => {
    const { root, bin } = makeMockToolset();
    const backupRoot = path.join(root, "backups");
    const mediaPayload = Buffer.from("PNG-STORY-MEDIA-BINARY");
    const avatarPayload = Buffer.from("AVATAR-JPEG-BINARY");

    const mockFetch: typeof fetch = async (input, init = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/storage/v1/bucket")) {
        return new Response(
          JSON.stringify([
            { id: "stories-media", name: "stories-media", public: false },
            { id: "profile-media", name: "profile-media", public: true },
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith("/storage/v1/object/list/stories-media")) {
        const body = JSON.parse(String(init.body));
        if (body.prefix === "") {
          return new Response(
            JSON.stringify([{ name: "user-1", id: null }]),
            { status: 200 },
          );
        }
        if (body.prefix === "user-1") {
          return new Response(
            JSON.stringify([{ name: "clip.png", id: "obj-1" }]),
            { status: 200 },
          );
        }
      }
      if (url.endsWith("/storage/v1/object/list/profile-media")) {
        return new Response(
          JSON.stringify([{ name: "avatar.jpg", id: "obj-2" }]),
          { status: 200 },
        );
      }
      if (url.endsWith("/storage/v1/object/authenticated/stories-media/user-1/clip.png")) {
        return new Response(mediaPayload, { status: 200 });
      }
      if (url.endsWith("/storage/v1/object/authenticated/profile-media/avatar.jpg")) {
        return new Response(avatarPayload, { status: 200 });
      }
      if (url.endsWith("/auth/v1/settings")) {
        return new Response(
          JSON.stringify({
            disable_signup: false,
            password_hibp_enabled: false,
            smtp_pass: "secret-should-disappear",
            external: { email: true },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const { bundleDir, manifestPath, manifest } = await createSupabaseBackupBundle({
      backupRoot,
      timestamp: "20261222T120000Z",
      fetchImpl: mockFetch,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        TMPDIR: root,
        BACKUP_AGE_RECIPIENT: "age1testrecipient",
        SUPABASE_DB_URL: "postgresql://postgres:secret@db.example.test:5432/postgres",
        SUPABASE_URL: "https://staging.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
      },
    });

    expect(statSync(bundleDir).mode & 0o777).toBe(0o700);
    expect(statSync(manifestPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(bundleDir).some((n) => n === "storage")).toBe(false);
    expect(existsSync(path.join(bundleDir, "storage-objects.tar.age"))).toBe(true);
    expect(manifest.buckets).toHaveLength(2);
    expect(manifest.objects).toEqual([
      {
        bucket: "stories-media",
        path: "user-1/clip.png",
        sizeBytes: mediaPayload.length,
        sha256: createHash("sha256").update(mediaPayload).digest("hex"),
      },
      {
        bucket: "profile-media",
        path: "avatar.jpg",
        sizeBytes: avatarPayload.length,
        sha256: createHash("sha256").update(avatarPayload).digest("hex"),
      },
    ]);

    const authConfig = readFileSync(path.join(bundleDir, "auth-config.json"), "utf8");
    expect(authConfig).not.toContain("secret-should-disappear");
  });

  it("refuses unencrypted backup bundles when BACKUP_AGE_RECIPIENT is absent", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mindspool-bundle-nokey-"));
    tempDirs.push(root);
    await expect(
      createSupabaseBackupBundle({
        backupRoot: path.join(root, "backups"),
        env: {
          ...process.env,
          BACKUP_AGE_RECIPIENT: "",
          SUPABASE_DB_URL: "postgresql://postgres:pw@db.example.test:5432/postgres",
          SUPABASE_URL: "https://staging.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
        },
      }),
    ).rejects.toThrow(/BACKUP_AGE_RECIPIENT is required/i);
  });
});
