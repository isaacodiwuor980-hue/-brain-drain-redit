/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notification, Post } from "@/lib/types";

const mock = vi.hoisted(() => ({
  notifications: [] as Notification[],
  markAsRead: vi.fn(),
  markAllAsRead: vi.fn(),
  getStrict: vi.fn(),
  setLocation: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/hooks/use-notifications", () => ({
  useNotifications: () => ({
    notifications: mock.notifications,
    markAsRead: mock.markAsRead,
    markAllAsRead: mock.markAllAsRead,
  }),
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "alice", uid: "alice", displayName: "Alice" } }),
}));
vi.mock("@/lib/db", () => ({ idb: { getStrict: mock.getStrict } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/notifications", mock.setLocation] }));

import { NotificationsPage } from "../pages/NotificationsPage";

const notification: Notification = {
  id: "notification-1",
  type: "reply",
  actorName: "Alice",
  content: "replied to your post",
  read: false,
  postId: "post-1",
  createdAt: Date.now(),
  localOwnerId: "alice",
};
const ownedPost: Post = {
  id: "post-1",
  userId: "alice",
  localOwnerId: "alice",
  topicId: "general",
  content: "Owned post",
  createdAt: 1,
  reactions: {},
  commentCount: 0,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function renderPage() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<NotificationsPage />);
  });
}

async function clickNotification() {
  const row = Array.from(container.querySelectorAll("button.cursor-pointer"))
    .find((element) => element.textContent?.includes("replied to your post")) as HTMLButtonElement | undefined;
  expect(row).toBeTruthy();
  expect(row?.tagName).toBe("BUTTON");
  await act(async () => {
    row!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.notifications = [notification];
  mock.markAsRead.mockResolvedValue(undefined);
  mock.markAllAsRead.mockResolvedValue(undefined);
  mock.getStrict.mockResolvedValue(ownedPost);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("notification deep-link ownership", () => {
  it("opens a valid post readable by the active account", async () => {
    await renderPage();
    await clickNotification();

    expect(mock.getStrict).toHaveBeenCalledWith("posts", "post-1");
    expect(mock.markAsRead).toHaveBeenCalledWith("notification-1");
    expect(mock.setLocation).toHaveBeenCalledWith("/?postId=post-1");
  });

  it("does not mark or open a notification for another account's private post", async () => {
    mock.getStrict.mockResolvedValue({ ...ownedPost, localOwnerId: "bob", userId: "bob" });
    await renderPage();
    await clickNotification();

    expect(mock.markAsRead).not.toHaveBeenCalled();
    expect(mock.setLocation).toHaveBeenCalledWith("/");
    expect(mock.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "That content is no longer available" }));
  });

  it("blocks navigation when the cached post cannot be read", async () => {
    mock.getStrict.mockRejectedValue(new Error("storage blocked"));
    await renderPage();
    await clickNotification();

    expect(mock.markAsRead).not.toHaveBeenCalled();
    expect(mock.setLocation).not.toHaveBeenCalled();
    expect(mock.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not open this notification" }));
  });
});
