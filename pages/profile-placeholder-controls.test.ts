import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps profile content truthful when social data sources are unavailable", () => {
  const source = readFileSync(new URL("./ProfilePage.tsx", import.meta.url), "utf8");

  expect(source).not.toContain("Building things");
  expect(source).not.toContain("Cognitive Architecture Base");
  expect(source).not.toContain("User {m}");
  expect(source).not.toContain("handleShare");
  expect(source).not.toContain("Share Profile");
  expect(source).not.toContain("activitySearch");
  expect(source).not.toContain("Save Status");
  expect(source).toContain("Mentions unavailable");
  expect(source).toContain("Saved items unavailable");
  expect(source).toContain("uploadInFlightRef.current");
  expect(source).toContain("disabled={isUploadingProfileImage}");
  expect(source).toContain("input.value = \"\"");
});
