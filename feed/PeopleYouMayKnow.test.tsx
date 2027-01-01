import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PeopleYouMayKnow } from "./PeopleYouMayKnow";

describe("Circle-based people discovery placeholder", () => {
  it("states that suggestions are paused until Circle authorization is ready", () => {
    const markup = renderToStaticMarkup(<PeopleYouMayKnow />);
    expect(markup).toContain("Circle-based people discovery");
    expect(markup).toContain("shared Circle membership");
    expect(markup).toContain("Suggestions will come from people in your Circles");
    expect(markup).toContain("Paused");
    expect(markup).not.toContain("shared topic");
    expect(markup).not.toContain("<button");
  });
});
