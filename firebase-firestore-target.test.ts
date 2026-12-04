import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Firebase Firestore rules target", () => {
  it("deploys the rules to the exact named database opened by the app", () => {
    const appConfig = JSON.parse(readFileSync("firebase-applet-config.json", "utf8")) as { firestoreDatabaseId?: string };
    const firebaseJson = JSON.parse(readFileSync("firebase.json", "utf8")) as {
      firestore?: Array<{ database?: string; rules?: string }>;
    };
    expect(appConfig.firestoreDatabaseId).toBeTruthy();
    expect(firebaseJson.firestore).toContainEqual({
      database: appConfig.firestoreDatabaseId,
      rules: "firestore.rules",
    });
  });
});
