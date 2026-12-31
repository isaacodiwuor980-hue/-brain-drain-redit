// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CircleComposer } from "./CircleComposer";

const addPost = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-social", () => ({ useSocial: () => ({ addPost }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  addPost.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<CircleComposer circleId="c1" circleName="Research" authorId="u1" authorName="Ann" checkIn={<p>mood form</p>} />);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const click = (text: string) => act(async () => { button(text).click(); });
const type = (value: string) => act(async () => {
  const box = host.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, value);
  box.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("CircleComposer", () => {
  it("publishes into this Circle and clears the box", async () => {
    addPost.mockResolvedValue({ status: "saved-locally" });
    await type("  Hello members  ");
    await click("Post");
    expect(addPost.mock.calls[0][0]).toMatchObject({ content: "Hello members", communityId: "c1", audience: "circle", userId: "u1" });
    expect(host.querySelector("textarea")!.value).toBe("");
  });

  it("keeps the draft when saving fails", async () => {
    addPost.mockRejectedValue(new Error("storage full"));
    await type("Do not lose this");
    await click("Post");
    expect(host.querySelector("textarea")!.value).toBe("Do not lose this");
  });

  it("requires a title for an article and shows check-in only on request", async () => {
    await click("Article");
    await type("Body without a title");
    await click("Post");
    expect(addPost).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("mood form");
    await click("Check in");
    expect(host.textContent).toContain("mood form");
  });

  it("publishes a question when Ask is chosen", async () => {
    addPost.mockResolvedValue({ status: "saved-locally" });
    await click("Ask");
    await type("Who has tried this?");
    await click("Post");
    expect(addPost.mock.calls[0][0]).toMatchObject({ postType: "question", communityId: "c1" });
    expect(button("Ask").getAttribute("aria-pressed")).toBe("false");
  });
});
