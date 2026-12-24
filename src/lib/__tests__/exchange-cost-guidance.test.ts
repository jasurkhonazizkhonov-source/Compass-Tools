import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { EXCHANGE_COST_LABEL, exchangeCostHelp } from "../exchange-cost-guidance";

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

describe("what Ticket Nett Cost means on an exchange booking", () => {
  it("the help says it is the ADDITIONAL cost, not the price of the whole new ticket, and what the customer is charged", () => {
    const help = exchangeCostHelp(1234.5);
    expect(help).toMatch(/ADDITIONAL cost/);
    expect(help).toMatch(/not the price of the whole new ticket/);
    expect(help).toContain("$1,234.50");
    expect(help).toMatch(/original sale keeps its own profit/);
    expect(exchangeCostHelp(null)).not.toContain("charged");
  });

  it("the field label itself says so", () => {
    expect(EXCHANGE_COST_LABEL).toMatch(/exchange: additional cost only/);
  });

  it("the booking page tells the form when the booking is on an exchange quote, and the form shows the label and the help in both edit and read-only view", () => {
    expect(read("src/app/(crm)/bookings/[id]/page.tsx")).toMatch(/isExchange=\{booking\.quote\.originalQuoteId != null\}/);
    const form = read("src/components/bookings/booking-ticketing-form.tsx");
    expect(form.match(/exchangeCostHelp\(totalSellingPrice\)/g)?.length).toBe(2);
    expect(form.match(/isExchange \? EXCHANGE_COST_LABEL/g)?.length).toBe(2);
  });
});
