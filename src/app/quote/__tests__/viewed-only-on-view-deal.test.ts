import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// A structural guard for the approved rule: a quote becomes VIEWED only when the customer clicks View Deal. No customer-facing PAGE (or the tracking pixel route) may call the
// VIEWED transition while rendering, because an e-mail scanner or link preview renders them too. (The real-database behaviour is in quote-viewed-tracking.integration.test.ts.)
const root = path.resolve(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("VIEWED is recorded only by the View Deal button", () => {
  it.each(["[token]/page.tsx", "[token]/book/page.tsx", "[token]/confirmation/page.tsx", "[token]/not-found.tsx"])("%s never calls the VIEWED tracking action", (file) => {
    if (!fs.existsSync(path.join(root, file))) return;
    expect(read(file)).not.toMatch(/trackViewDealClicked/);
  });

  it("the tracking pixel route can only reach READ", () => {
    const route = fs.readFileSync(path.resolve(root, "..", "api/track/quote-open/[token]/route.ts"), "utf8");
    expect(route).toMatch(/trackQuoteView/);
    expect(route).not.toMatch(/trackViewDealClicked|"VIEWED"/);
  });

  it("the quote page renders the client View Deal button, and only that component calls the action", () => {
    expect(read("[token]/page.tsx")).toMatch(/<ViewDealButton token=\{token\} \/>/);
    const button = fs.readFileSync(path.resolve(root, "../../components/customer/view-deal-button.tsx"), "utf8");
    expect(button).toMatch(/"use client"/);
    expect(button).toMatch(/trackViewDealClicked/);
  });
});

describe("\"booking form opened\" is recorded on interaction, not on page fetch", () => {
  it("the booking page does not write the activity while rendering", () => {
    expect(read("[token]/book/page.tsx")).not.toMatch(/trackBookingFormStarted\(/);
  });

  it("the form records it once, on the first focus or press inside the form", () => {
    const flow = fs.readFileSync(path.resolve(root, "../../components/booking/booking-flow.tsx"), "utf8");
    expect(flow).toMatch(/"use client"/);
    expect(flow).toMatch(/onFocusCapture={noteFormStarted}/);
    expect(flow).toMatch(/onPointerDownCapture={noteFormStarted}/);
    expect(flow).toMatch(/formStartedRef.current/);
    expect((flow.match(/trackBookingFormStarted\(/g) ?? []).length).toBe(1);
  });
});
