// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import "@/test/rtl-setup";

// A menu may only contain menu items. The bell used to hold a bare button ("Mark all read") and a bare paragraph (the empty
// state), which a screen reader cannot reach or announce correctly with the arrow keys.

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
const actions = vi.hoisted(() => ({
  fetchMyNotifications: vi.fn(),
  markNotificationRead: vi.fn(async () => undefined),
  markAllNotificationsRead: vi.fn(async () => undefined),
}));
vi.mock("@/server/actions/notifications", () => actions);

import { NotificationBell } from "../notification-bell";

const UNREAD = {
  id: "n-1",
  type: "NEW_SUBSCRIBER",
  title: "A new subscriber",
  body: null,
  readAt: null,
  createdAt: new Date(),
  task: null,
  lead: null,
  quote: null,
  contactInquiry: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
});

async function openMenu(buttonName: RegExp) {
  const trigger = await screen.findByRole("button", { name: buttonName });
  fireEvent.keyDown(trigger, { key: "Enter" });
  return screen.findByRole("menu");
}

describe("NotificationBell menu structure", () => {
  it("offers 'Mark all read' as a menu item, keeps the menu open and clears the unread count", async () => {
    actions.fetchMyNotifications.mockResolvedValue({ items: [UNREAD], unreadCount: 1 });
    render(<NotificationBell accountId="account-mark-all" />);

    const menu = await openMenu(/Notifications, 1 unread/);
    expect(within(menu).queryByRole("button")).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Mark all read" }));

    await waitFor(() => expect(actions.markAllNotificationsRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(menu).queryByRole("menuitem", { name: "Mark all read" })).toBeNull());
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /A new subscriber/ })).toBeInTheDocument();
  });

  it("shows the empty state as a disabled menu item", async () => {
    actions.fetchMyNotifications.mockResolvedValue({ items: [], unreadCount: 0 });
    render(<NotificationBell accountId="account-empty" />);

    const menu = await openMenu(/^Notifications$/);
    expect(within(menu).getByRole("menuitem", { name: "No notifications yet." })).toHaveAttribute("aria-disabled", "true");
  });
});
