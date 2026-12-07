import { describe, it, expect } from "vitest";
import { computeBookingAmounts, convertAmount, formatMoney, SUPPORTED_CURRENCIES } from "@/lib/currency";
import { signedAmountText, frozenRateText } from "@/lib/signed-amount";
import { calculatePricing } from "@/lib/pricing";

// The gratuity the customer picks is an amount in the QUOTE'S currency: what the button says is what is charged, and the USD figure is derived from it.
const quote = { adults: 2, children: 1, infants: 0, adultPrice: 400, childPrice: 150, infantPrice: 0, taxes: 33.33, serviceFee: 16.67 };
const RATES = { USD: 1, EUR: 0.92, GBP: 0.79, CAD: 1.36, AUD: 1.52 } as const;

describe("computeBookingAmounts", () => {
  it("covers every supported currency", () => {
    expect(Object.keys(RATES).sort()).toEqual([...SUPPORTED_CURRENCIES].sort());
  });

  it.each(SUPPORTED_CURRENCIES)("%s: the chosen gratuity is charged exactly, never converted forward", (currency) => {
    const rate = RATES[currency];
    const without = computeBookingAmounts(quote, 0, rate);
    for (const chosen of [25, 50, 100, 150, 200, 250, 300, 12.34]) {
      const r = computeBookingAmounts(quote, chosen, rate);
      expect(r.customer.gratuity).toBe(chosen);
      expect(r.customer.total).toBe(Math.round((without.customer.total + chosen) * 100) / 100);
      expect(formatMoney(r.customer.gratuity, currency)).toBe(formatMoney(chosen, currency));
      // the other lines do not move with the gratuity
      expect({ ...r.customer, gratuity: 0, total: 0 }).toEqual({ ...without.customer, total: 0 });
      // USD ledger: the same amount divided by the same rate
      expect(r.usd.gratuity).toBe(Math.round((chosen / rate + Number.EPSILON) * 100) / 100);
      expect(r.usd.total).toBe(Math.round((without.usd.total + r.usd.gratuity) * 100) / 100);
    }
  });

  it("without a gratuity the charge is the converted quote total, as before", () => {
    const r = computeBookingAmounts(quote, 0, 1.52);
    expect(r.customer.total).toBe(convertAmount(calculatePricing({ ...quote, gratuity: 0 }).total, 1.52));
  });

  it("a USD quote is identical to the plain USD calculation", () => {
    const r = computeBookingAmounts(quote, 100, 1);
    expect(r.usd).toEqual(calculatePricing({ ...quote, gratuity: 100 }));
    expect(r.customer.total).toBe(r.usd.total);
  });

  it("the reported case: C$50 on a CAD quote adds C$50, not C$68", () => {
    const r = computeBookingAmounts({ ...quote, adults: 1, children: 0, adultPrice: 1000, taxes: 0, serviceFee: 0 }, 50, 1.36);
    expect(r.customer).toMatchObject({ gratuity: 50, total: 1410 });
    expect(r.usd).toMatchObject({ gratuity: 36.76, total: 1036.76 });
  });

  it("ignores a negative or non-numeric gratuity and keeps two decimals", () => {
    expect(computeBookingAmounts(quote, -10, 1.5).customer.gratuity).toBe(0);
    expect(computeBookingAmounts(quote, Number.NaN, 1.5).customer.gratuity).toBe(0);
    expect(computeBookingAmounts(quote, 10.005, 1.5).customer.gratuity).toBe(10.01);
  });
});

describe("signed amounts", () => {
  it("shows the signed currency with its stored USD equivalent, and a USD quote only once", () => {
    expect(signedAmountText({ currency: "AUD", signed: "1520.00", usd: "1000.00" })).toEqual({ primary: "A$1,520.00", usdEquivalent: "USD $1,000.00" });
    expect(signedAmountText({ currency: "USD", signed: 1000, usd: 1000 })).toEqual({ primary: "$1,000.00", usdEquivalent: null });
    for (const currency of ["CAD", "EUR", "GBP"]) expect(signedAmountText({ currency, signed: 10, usd: 9 }).usdEquivalent).toBe("USD $9.00");
  });

  it("uses the stored figures as they are: nothing is converted again", () => {
    // a stored pair that no current rate would produce stays exactly as stored
    expect(signedAmountText({ currency: "GBP", signed: 100, usd: 55.55 }).usdEquivalent).toBe("USD $55.55");
  });

  it("names the frozen rate only when there is one", () => {
    expect(frozenRateText("AUD", "1.52")).toBe("1 USD = 1.5200 AUD, fixed when the quote was sent");
    expect(frozenRateText("USD", 1)).toBeNull();
    expect(frozenRateText("EUR", null)).toBeNull();
  });
});
