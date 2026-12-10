import { describe, expect, it } from "vitest";
import { getLocalBrainStatusChangeCopy, getLocalBrainStatusLabel } from "./brain-local-status";

describe("local Brain sharing markers", () => {
  it("never describes local metadata as a public publication", () => {
    expect(getLocalBrainStatusLabel("public_repo")).toBe("Share marker (local)");
    const copy = getLocalBrainStatusChangeCopy("Systems map", true);
    expect(copy.title).toBe("Local share marker updated");
    expect(copy.description).toContain("in this browser only");
    expect(copy.description).toContain("not uploaded");
    expect(copy.description).toContain("not uploaded or made publicly discoverable");
  });

  it("describes private and archived values as local markers", () => {
    expect(getLocalBrainStatusLabel("private")).toBe("Private (local)");
    expect(getLocalBrainStatusLabel(undefined)).toBe("Private (local)");
    expect(getLocalBrainStatusLabel("archived")).toBe("Archived marker (local)");
  });

  it("does not imply that changing the local marker revokes portable links or cloud copies", () => {
    const copy = getLocalBrainStatusChangeCopy("Systems map", false);
    expect(copy.description).toContain("does not revoke portable links");
    expect(copy.description).toContain("separate server copy");
  });
});
