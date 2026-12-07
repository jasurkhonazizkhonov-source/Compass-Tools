// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/test/rtl-setup";
import { ViewDealButton } from "../view-deal-button";

// "Viewed" means the customer deliberately clicked View Deal. Rendering the button, or the page around it, records nothing.
const { trackViewDealClicked } = vi.hoisted(() => ({ trackViewDealClicked: vi.fn<(token: string) => Promise<undefined>>(async () => undefined) }));
vi.mock("@/server/actions/booking", () => ({ trackViewDealClicked }));

beforeEach(() => vi.clearAllMocks());

describe("ViewDealButton", () => {
  it("links to the booking page and records nothing just by being shown", () => {
    render(<ViewDealButton token="tok_ABC-123" />);
    expect(screen.getByRole("link", { name: "View Deal" })).toHaveAttribute("href", "/quote/tok_ABC-123/book");
    expect(trackViewDealClicked).not.toHaveBeenCalled();
  });

  it("a click records the view once, with this quote's token", async () => {
    render(<ViewDealButton token="tok_ABC-123" />);
    await userEvent.click(screen.getByRole("link", { name: "View Deal" }));
    expect(trackViewDealClicked).toHaveBeenCalledTimes(1);
    expect(trackViewDealClicked).toHaveBeenCalledWith("tok_ABC-123");
  });

  it("Enter on the focused link counts as a click", async () => {
    render(<ViewDealButton token="tok_ABC-123" />);
    screen.getByRole("link", { name: "View Deal" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(trackViewDealClicked).toHaveBeenCalledTimes(1);
  });

  it("a middle click (open in a new tab) counts; other mouse buttons do not", () => {
    render(<ViewDealButton token="tok_ABC-123" />);
    const link = screen.getByRole("link", { name: "View Deal" });
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    expect(trackViewDealClicked).not.toHaveBeenCalled();
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(trackViewDealClicked).toHaveBeenCalledTimes(1);
  });

  it("repeated clicks each send the (idempotent) request, and a failing request never breaks the link", async () => {
    trackViewDealClicked.mockRejectedValueOnce(new Error("network"));
    render(<ViewDealButton token="tok_ABC-123" />);
    const link = screen.getByRole("link", { name: "View Deal" });
    await userEvent.click(link);
    await userEvent.click(link);
    expect(trackViewDealClicked).toHaveBeenCalledTimes(2);
    expect(link).toHaveAttribute("href", "/quote/tok_ABC-123/book");
  });
});
