// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/test/rtl-setup";

// "Connect Gmail" first tells the person, in plain words, what Google will ask for; only "Continue to Google" starts the real flow (and so Google's own consent screen).
const startGmailConnect = vi.fn(async () => undefined);
vi.mock("@/server/actions/dev-session", () => ({ signOut: vi.fn() }));
vi.mock("@/server/actions/gmail-connect", () => ({ startGmailConnect: (...a: unknown[]) => (startGmailConnect as (...args: unknown[]) => Promise<void>)(...a), disconnectGmail: vi.fn() }));
import { AccountMenu } from "../account-menu";

const ME = { id: "1", fullName: "Jane Smith", email: "jane@example.test", role: "TRAVEL_AGENT" as const };
beforeEach(() => startGmailConnect.mockClear());

async function openConnect(status: "NOT_CONNECTED" | "REVOKED") {
  const user = userEvent.setup();
  render(<AccountMenu current={ME} gmailStatus={status} />);
  await user.click(screen.getByRole("button", { name: /Account menu for Jane Smith/ }));
  await user.click(await screen.findByRole("menuitem", { name: status === "REVOKED" ? /Reconnect Gmail/ : /Connect Gmail/ }));
  return { user, dialog: await screen.findByRole("alertdialog") };
}

describe("AccountMenu - Connect Gmail", () => {
  it("shows what will be asked of Google first and starts nothing yet", async () => {
    const { dialog } = await openConnect("NOT_CONNECTED");
    expect(within(dialog).getByText("Send email on your behalf")).toBeInTheDocument();
    expect(within(dialog).getByText("View email message metadata")).toBeInTheDocument();
    expect(dialog.textContent).toContain("(optional)");
    expect(dialog.textContent).toMatch(/never reads the content of your email/);
    expect(dialog.textContent).toMatch(/may show a notice that the app is not verified/);
    expect(startGmailConnect).not.toHaveBeenCalled();
  });

  it("the explanation is valid HTML (block content is never inside a paragraph) and logs no nesting or hydration error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { dialog } = await openConnect("NOT_CONNECTED");
    const explainer = within(dialog).getByTestId("gmail-permissions-explainer");
    expect(explainer.closest("p")).toBeNull();
    expect(explainer.parentElement?.tagName).toBe("DIV");
    expect(errors.mock.calls.map((c) => String(c[0])).filter((m) => /cannot be a descendant|cannot contain a nested|hydration/i.test(m))).toEqual([]);
    errors.mockRestore();
  });

  it("Continue to Google starts the connection; Cancel does not", async () => {
    const first = await openConnect("NOT_CONNECTED");
    await first.user.click(within(first.dialog).getByRole("button", { name: "Cancel" }));
    expect(startGmailConnect).not.toHaveBeenCalled();
  });

  it("Continue to Google starts the real flow", async () => {
    const { user, dialog } = await openConnect("REVOKED");
    expect(within(dialog).getByText("Reconnect your Gmail")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Continue to Google" }));
    expect(startGmailConnect).toHaveBeenCalledTimes(1);
  });
});
