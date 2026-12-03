import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const rules = readFileSync(fileURLToPath(new URL("../firestore.rules", import.meta.url)), "utf8");

describe("Firestore client-write safety", () => {
  it("does not expose device-local challenge documents or answer keys", () => {
    const block = rules.match(/match \/daily_challenges\/\{challengeId\} \{([\s\S]*?)\n {4}\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain("allow read, write: if false;");
  });

  it("keeps challenge attempts read-only until a trusted server writer exists", () => {
    const block = rules.match(/match \/user_challenge_attempts\/\{attemptId\} \{([\s\S]*?)\n {4}\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain("allow read: if isSignedIn() && request.auth.uid == resource.data.userId;");
    expect(block).toContain("allow write: if false;");
    expect(block).not.toMatch(/allow\s+(create|update|delete)\s*:/);
  });

  it("retains a default-deny rule for unmatched documents", () => {
    expect(rules).toMatch(/match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  });
});
