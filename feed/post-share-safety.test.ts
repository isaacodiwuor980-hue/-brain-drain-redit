import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps duplicate-post and local-only direct sharing paused while link sharing remains available", () => {
  const source = readFileSync(new URL("./PostCard.tsx", import.meta.url), "utf8");
  const compactSource = source.replace(/\s+/g, " ");
  expect(compactSource).toContain("const UNSAFE_POST_SHARING_ENABLED = false");
  expect(compactSource).toContain("const currentUserId = profileMatchesActiveUser ? profile?.id ?? null : null;");
  expect(compactSource).not.toContain('const currentUserId = "me";');

  for (const handler of ["handleShareAsPost", "handleShareToCircle", "handleShareToFollower"]) {
    expect(source).toMatch(
      new RegExp(
        `const ${handler} = async [\\s\\S]*?if \\(!UNSAFE_POST_SHARING_ENABLED \\|\\| !currentUserId \\|\\| post\\.localOnly === true\\) return;`,
      ),
    );
  }

  for (const handler of ["handleCopyPostLink", "handleSharePost"]) {
    expect(source).toMatch(
      new RegExp(
        `const ${handler} = async [\\s\\S]*?if \\(post\\.localOnly\\)[\\s\\S]*?Device-only post`,
      ),
    );
  }

  // Menu controls are independently disabled for device-only records, even
  // if the global release interlock is changed in a future deployment.
  expect(compactSource).toContain(
    "disabled={!UNSAFE_POST_SHARING_ENABLED || post.localOnly === true} onClick={() => void handleShareAsPost()}",
  );
  expect(compactSource).toContain(
    'disabled={!UNSAFE_POST_SHARING_ENABLED || post.localOnly === true} onClick={() => { triggerHaptic("selection"); setIsShareToOpen(true); }}',
  );
  expect(compactSource).toContain("handleCopyPostLink");
});
