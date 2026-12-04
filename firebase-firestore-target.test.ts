import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Firebase Firestore rules target", () => {
  it("deploys the rules to the exact named database opened by the app", () => {
    const appConfig = JSON.parse(readFileSync("firebase-applet-config.json", "utf8")) as { firestoreDatabaseId?: string };
    const firebaseJson = JSON.parse(readFileSync("firebase.json", "utf8")) as {
      firestore?: Array<{ database?: string; rules?: string; indexes?: string }>;
    };
    expect(appConfig.firestoreDatabaseId).toBeTruthy();
    expect(firebaseJson.firestore).toEqual(expect.arrayContaining([
      expect.objectContaining({
        database: appConfig.firestoreDatabaseId,
        rules: "firestore.rules",
        indexes: "firestore.indexes.json",
      }),
    ]));
  });
});
