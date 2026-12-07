// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/test/rtl-setup";
import { QuoteActions } from "../quote-actions";
import type { QuoteStatus } from "@/generated/prisma/client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/server/actions/quotes", () => ({ sendQuote: vi.fn(), cancelQuote: vi.fn(), replaceQuoteLink: vi.fn() }));

const show = (status: QuoteStatus) => render(<QuoteActions quoteId="q1" status={status} emails={["a@example.test"]} viewDealUrl="https://x.test/quote/t" />);

describe("Send / Resend button", () => {
  it.each([
    ["DRAFT", "Send Quote"],
    ["SENT", "Resend Quote"],
    ["READ", "Resend Quote"],
    ["VIEWED", "Resend Quote"],
  ] as const)("a %s quote offers %s", (status, label) => {
    show(status);
    expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
  });

  it.each(["SIGNED", "BOOKED", "CHARGED", "CANCELED", "PENDING_CANCELLATION_APPROVAL"] as const)("a %s quote never offers sending", (status) => {
    show(status);
    expect(screen.queryByRole("button", { name: /^(Send|Resend)/ })).toBeNull();
  });
});
