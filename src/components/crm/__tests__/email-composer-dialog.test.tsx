// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@/test/rtl-setup";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";

// The manual email composers (Leads, Contacts, subscriber replies, Get in Touch). The layout itself - a long message scrolling inside the message box while
// the buttons stay on screen - needs a real browser (docs: browser check); what is checked here is behaviour and that every entry uses the shared layout.

const actions = vi.hoisted(() => ({ sendLeadEmail: vi.fn(), sendContactEmail: vi.fn(), respondToUnsubscribedSubscriber: vi.fn(), sendInquiryEmail: vi.fn() }));
vi.mock("@/server/actions/leads", () => ({ sendLeadEmail: actions.sendLeadEmail }));
vi.mock("@/server/actions/contacts", () => ({ sendContactEmail: actions.sendContactEmail }));
vi.mock("@/server/actions/subscribers", () => ({ respondToUnsubscribedSubscriber: actions.respondToUnsubscribedSubscriber }));
vi.mock("@/server/actions/contact-inquiries", () => ({ sendInquiryEmail: actions.sendInquiryEmail }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { EmailComposerButton } from "../email-composer-dialog";
import { InquiryEmailComposerButton } from "@/components/get-in-touch/inquiry-email-composer-dialog";
import { COMPOSER_DIALOG, COMPOSER_MESSAGE } from "../composer-layout";
import { resetStaleAppForTests, isAppStale } from "@/lib/stale-app";

const LONG = "A long paragraph about the itinerary.\n".repeat(400); // 15,200 characters: long, and within the limit
const recipient = [{ id: "email-1", display: "c***@example.test", address: null }];

beforeEach(() => {
  vi.clearAllMocks();
  resetStaleAppForTests();
});
afterEach(() => {
  cleanup();
});

function open(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function write(message = LONG) {
  fireEvent.change(screen.getByLabelText("Subject *"), { target: { value: "Your quote" } });
  fireEvent.change(screen.getByLabelText("Message *"), { target: { value: message } });
}

describe("email composers", () => {
  it.each([
    ["lead", () => render(<EmailComposerButton leadId="lead-1" recipients={recipient} contactName="Dana Fox" />), "Email Dana Fox"],
    ["contact", () => render(<EmailComposerButton contactId="contact-1" recipients={recipient} contactName="Dana Fox" />), "Email Dana Fox"],
    ["subscriber reply", () => render(<EmailComposerButton subscriberId="sub-1" emails={["dana@example.test"]} contactName="dana@example.test" triggerLabel="Respond" context={<p>Reason</p>} />), /Respond/],
    ["website inquiry", () => render(<InquiryEmailComposerButton inquiryId="inq-1" source="BUSINESS_FLIGHTS_WEBSITE" email="dana@example.test" contactName="Dana Fox" />), "Email"],
  ] as const)("the %s composer names its fields and bounds its height", (_kind, renderIt, trigger) => {
    renderIt();
    open(trigger);
    expect(screen.getByRole("dialog").className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(COMPOSER_DIALOG).toContain("flex-col");
    expect(screen.getByLabelText("To")).toBeDisabled();
    expect(screen.getByLabelText("Subject *")).toHaveAttribute("aria-required", "true");
    for (const cls of COMPOSER_MESSAGE.split(" ")) expect(screen.getByLabelText("Message *").className.split(" ")).toContain(cls);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
  });

  it("sends the whole long message once to the chosen recipient, however often Send is clicked", async () => {
    let finish: () => void = () => undefined;
    actions.sendContactEmail.mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ ok: true }))));
    render(<EmailComposerButton contactId="contact-1" recipients={recipient} contactName="Dana Fox" />);
    open("Email Dana Fox");
    write();
    const send = screen.getByRole("button", { name: "Send" });
    fireEvent.click(send);
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(send).toBeDisabled());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(actions.sendContactEmail).toHaveBeenCalledTimes(1);
    expect(actions.sendContactEmail).toHaveBeenCalledWith("contact-1", { subject: "Your quote", body: LONG.trim(), recipientIds: ["email-1"] });
    expect(actions.sendLeadEmail).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("groups several recipients under the To label", () => {
    render(<EmailComposerButton leadId="lead-1" recipients={[...recipient, { id: "email-2", display: "d***@example.test", address: null }]} contactName="Dana Fox" />);
    open("Email Dana Fox");
    expect(screen.getByRole("group", { name: "To" })).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("Cancel closes without sending", () => {
    render(<EmailComposerButton leadId="lead-1" recipients={recipient} contactName="Dana Fox" />);
    open("Email Dana Fox");
    write("short");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(actions.sendLeadEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["lead", () => render(<EmailComposerButton leadId="lead-1" recipients={recipient} contactName="Dana Fox" />), "Email Dana Fox", "sendLeadEmail"],
    ["website inquiry", () => render(<InquiryEmailComposerButton inquiryId="inq-1" source="BUSINESS_FLIGHTS_WEBSITE" email="dana@example.test" contactName="Dana Fox" />), "Email", "sendInquiryEmail"],
  ] as const)("a refused send from the %s composer shows the reason and keeps the text", async (_kind, renderIt, trigger, action) => {
    actions[action].mockResolvedValue({ ok: false, error: "Connect your Gmail account before sending email." });
    renderIt();
    open(trigger);
    write("Please see the options.");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Connect your Gmail account before sending email."));
    expect(screen.getByLabelText("Message *")).toHaveValue("Please see the options.");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says that a message is too long, with its length and the limit, and does not send it", () => {
    render(<EmailComposerButton leadId="lead-1" recipients={recipient} contactName="Dana Fox" />);
    open("Email Dana Fox");
    write("x".repeat(20_001));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/20,001 characters.*20,000/));
    expect(actions.sendLeadEmail).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Subject *")).toHaveAttribute("maxLength", "300");
  });

  it("keeps the text on screen when the tab is older than the server, and says the email was not sent", async () => {
    actions.sendLeadEmail.mockRejectedValue(new UnrecognizedActionError('Server Action "abc" was not found on the server.'));
    render(<EmailComposerButton leadId="lead-1" recipients={recipient} contactName="Dana Fox" />);
    open("Email Dana Fox");
    write();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("not sent")));
    expect(screen.getByLabelText("Message *")).toHaveValue(LONG);
    expect(isAppStale()).toBe(true);
    expect(toast.success).not.toHaveBeenCalled();
  });
});
