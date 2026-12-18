import { access, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const repositoryRoot = new URL("../../../", import.meta.url);

function readRootFile(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, repositoryRoot), "utf8");
}

async function exists(relativePath: string): Promise<boolean> {
  try {
    await access(new URL(relativePath, repositoryRoot));
    return true;
  } catch {
    return false;
  }
}

describe("Supabase-only authentication boundary", () => {
  it("keeps Firebase packages out of the manifest and lockfile", async () => {
    const packageManifest = JSON.parse(await readRootFile("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const lockfile = JSON.parse(await readRootFile("package-lock.json")) as {
      packages?: Record<string, { name?: string }>;
    };

    const directPackages = Object.keys({
      ...packageManifest.dependencies,
      ...packageManifest.devDependencies,
      ...packageManifest.optionalDependencies,
      ...packageManifest.peerDependencies,
    });
    const lockedPackages = Object.entries(lockfile.packages ?? {})
      .map(([path, metadata]) => {
        if (metadata.name) return metadata.name;
        return path.startsWith("node_modules/") ? path.slice("node_modules/".length) : path;
      })
      .filter((name) => name !== "");

    const isFirebasePackage = (name: string) =>
      name === "firebase" ||
      name.startsWith("firebase-") ||
      name.startsWith("@firebase/");

    expect(directPackages.filter(isFirebasePackage)).toEqual([]);
    expect(lockedPackages.filter(isFirebasePackage)).toEqual([]);
  });

  it("keeps Firebase runtime modules and deployment configuration absent", async () => {
    const obsoletePaths = [
      "firebase.json",
      ".firebaserc",
      "functions",
      "lib/firebase-app.ts",
      "lib/firebase-auth.ts",
      "lib/firebase-firestore.ts",
      "api-server/src/lib/firebase-auth.ts",
    ];
    const present = (await Promise.all(
      obsoletePaths.map(async (path) => ((await exists(path)) ? path : null)),
    )).filter((path): path is string => path !== null);

    expect(present).toEqual([]);

    const environmentExample = await readRootFile(".env.example");
    expect(environmentExample).not.toMatch(/^FIREBASE_[A-Z0-9_]*=/im);
  });

  it("keeps active API/client test fixtures free of retired provider labels", async () => {
    const activeFixturePaths = [
      "lib/api/communities.test.ts",
      "lib/api/habits.test.ts",
      "lib/api/messages.test.ts",
      "lib/api/comments.test.ts",
      "api-server/src/routes/posts.http.test.ts",
      "api-server/src/routes/habits.http.test.ts",
      "api-server/src/routes/profile-media.http.test.ts",
    ];
    const fixtures = await Promise.all(activeFixturePaths.map(readRootFile));

    for (const fixture of fixtures) {
      expect(fixture).not.toMatch(/firebase|firestore/i);
    }
  });

  it("verifies API bearer tokens through Supabase Auth and canonical UUIDs", async () => {
    const authMiddleware = await readRootFile("api-server/src/middleware/auth.ts");
    const authVerifier = await readRootFile("api-server/src/lib/supabase-auth.ts");
    const identityMiddleware = await readRootFile("api-server/src/middleware/identity-map.ts");

    expect(authMiddleware).toContain("verifySupabaseToken");
    expect(authMiddleware).toContain("SupabaseAuthInvalidTokenError");
    expect(authVerifier).toContain("auth/v1/user");
    expect(identityMiddleware).toContain("UUID_PATTERN");
    expect(identityMiddleware).not.toContain("user_identity_map");
    expect(authMiddleware).not.toMatch(/firebase/i);
    expect(authVerifier).not.toMatch(/firebase/i);
  });
});
