import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it("keeps duplicate-post and local-only direct sharing paused while link sharing remains available", () => {
  const source = readFileSync(new URL("./PostCard.tsx", import.meta.url), "utf8");
  const compactSource = source.replace(/\s+/g, " ");
  expect(compactSource).toContain("const UNSAFE_POST_SHARING_ENABLED = false");
  for (const handler of ["handleShareAsPost", "handleShareToCircle", "handleShareToFollower"]) {
    expect(source).toMatch(
      new RegExp(
        `const ${handler} = async [\\s\\S]*?if \\(!UNSAFE_POST_SHARING_ENABLED \\|\\| !currentUserId\\) return;`,
      ),
    );
  }
  // Sharing is exposed through menu items, not standalone buttons. Keep the
  // menu controls disabled while the server-side sharing transaction is paused,
  // and additionally block device-only records even if the global gate changes.
  expect(compactSource).toContain(
    "disabled={!UNSAFE_POST_SHARING_ENABLED || post.localOnly === true} onClick={() => void handleShareAsPost()}",
  );
  expect(compactSource).toContain(
    'disabled={!UNSAFE_POST_SHARING_ENABLED || post.localOnly === true} onClick={() => { triggerHaptic("selection"); setIsShareToOpen(true); }}',
  );
  expect(compactSource).toContain("handleCopyPostLink");
});
