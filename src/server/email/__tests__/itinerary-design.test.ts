import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildQuoteEmail,
  buildBookingConfirmationEmail,
  buildBookingSignedNotificationEmail,
  buildBookingProfitNotificationEmail,
  buildCancellationScheduledEmail,
  buildCancellationConfirmedEmail,
  buildMarketingCampaignEmail,
  buildSequenceEmail,
  type EmailPassenger,
  type EmailSegment,
} from "../templates";
import { CORPORATE, CORPORATE_LOGO } from "../itinerary-design";
import { contrastRatio, htmlToPlainText } from "../design-system";
import { makeLogoOnDark } from "@/lib/logo-processing";
import { toAirportDateTime } from "@/lib/airport-datetime";
import type { ResolvedCompanyBranding } from "@/lib/company-config";

// The approved design of every e-mail that carries a flight itinerary (screenshot "Concept 2: Modern Corporate Premium"): navy header with the logo in white, light blue band, white boxes,
// a navy bar over every leg, white flight cards with a blue accent line and large airport codes, a separate white signature section and a navy footer. These tests pin (1) that every itinerary
// builder uses the ONE shared itinerary component, (2) that no field the previous layout showed was lost, (3) logo handling, (4) plain text and MIME, and (5) that the ordinary e-mails are untouched.

const company: ResolvedCompanyBranding = {
  id: "c",
  name: "Test Travel Co",
  website: "https://test.example.com",
  phone: "+1 555 000 0000",
  brandColor: "#1c3a5e",
  logoEmailUrl: "https://test.example.com/logo-email.png",
  logoEmailOnDarkUrl: "https://test.example.com/logo-email-light.png",
  logoWebUrl: "https://test.example.com/logo.png",
  logoIconUrl: "https://test.example.com/icon.png",
  signatureTemplate: "Best regards,\n{{first_name}} {{last_name}}\n{{phone_number}}",
};
const agent = { fullName: "Tom Agent", email: "tom@example.test", phone: "+1 555 111 2222" };

let counter = 0;
const seg = (over: Partial<EmailSegment> = {}): EmailSegment => {
  counter += 1;
  return {
    id: `s${counter}`,
    airlineName: "British Airways",
    airlineCode: "BA",
    airlineLogoUrl: "https://test.example.com/ba.png",
    flightNumber: "112",
    cabin: "BUSINESS",
    bookingClass: "J",
    aircraft: "Boeing 777-300ER",
    operatingCarrierLabel: null,
    departureAirportCode: "JFK",
    departureCity: "New York",
    arrivalAirportCode: "LHR",
    arrivalCity: "London",
    departureAirportName: "John F. Kennedy International Airport",
    arrivalAirportName: "Heathrow Airport",
    departureAt: toAirportDateTime("2027-06-12", "22:30"),
    arrivalAt: toAirportDateTime("2027-06-13", "10:20"),
    durationMinutes: 410,
    departureTimezone: "America/New_York",
    arrivalTimezone: "Europe/London",
    connectionType: null,
    ...over,
  };
};
const roundTrip = (): EmailSegment[] => [
  seg({ id: "o1", airlineName: "Lufthansa", airlineCode: "LH", flightNumber: "401", departureAirportCode: "JFK", departureCity: "New York", arrivalAirportCode: "FRA", arrivalCity: "Frankfurt", departureAirportName: "John F. Kennedy International Airport", arrivalAirportName: "Frankfurt Airport", departureAt: toAirportDateTime("2027-05-01", "18:35"), arrivalAt: toAirportDateTime("2027-05-02", "08:15"), durationMinutes: 460, arrivalTimezone: "Europe/Berlin" }),
  seg({ id: "o2", airlineName: "Lufthansa", airlineCode: "LH", flightNumber: "778", aircraft: "Boeing 747-8", operatingCarrierLabel: "Operated by Singapore Airlines", departureAirportCode: "FRA", departureCity: "Frankfurt", arrivalAirportCode: "SIN", arrivalCity: "Singapore", departureAirportName: "Frankfurt Airport", arrivalAirportName: "Singapore Changi Airport", departureAt: toAirportDateTime("2027-05-02", "11:05"), arrivalAt: toAirportDateTime("2027-05-03", "05:30"), durationMinutes: 745, departureTimezone: "Europe/Berlin", arrivalTimezone: "Asia/Singapore", connectionType: "LAYOVER" }),
  seg({ id: "r1", airlineName: "Qatar Airways", airlineCode: "QR", flightNumber: "947", departureAirportCode: "SIN", departureCity: "Singapore", arrivalAirportCode: "DOH", arrivalCity: "Doha", departureAirportName: "Singapore Changi Airport", arrivalAirportName: "Hamad International Airport", departureAt: toAirportDateTime("2027-05-20", "01:15"), arrivalAt: toAirportDateTime("2027-05-20", "03:50"), durationMinutes: 455, departureTimezone: "Asia/Singapore", arrivalTimezone: "Asia/Qatar" }),
  seg({ id: "r2", airlineName: "Qatar Airways", airlineCode: "QR", flightNumber: "701", departureAirportCode: "DOH", departureCity: "Doha", arrivalAirportCode: "JFK", arrivalCity: "New York", departureAirportName: "Hamad International Airport", arrivalAirportName: "John F. Kennedy International Airport", departureAt: toAirportDateTime("2027-05-20", "09:00"), arrivalAt: toAirportDateTime("2027-05-20", "15:45"), durationMinutes: 825, departureTimezone: "Asia/Qatar", arrivalTimezone: "America/New_York", connectionType: "LAYOVER" }),
];
const pricing = { adults: 2, children: 1, infants: 1, adultPrice: 3180, childPrice: 2400, infantPrice: 300, taxes: 412.6, serviceFee: 150, gratuity: 45, total: 9667.6 };
const passengers: EmailPassenger[] = [{ type: "ADULT", firstName: "Mary Ann", middleName: null, lastName: "O'Neil-Smith", gender: "FEMALE", dateOfBirth: new Date("1975-05-02T00:00:00.000Z") }];

const quote = (over: Record<string, unknown> = {}) =>
  buildQuoteEmail({ customerFirstName: "Alexandra", customerLastName: "Whitfield", agentFullName: "Tom Agent", agent, tripType: "ROUND_TRIP", passengerCount: 4, segments: roundTrip(), pricing, viewDealUrl: "https://crm.example.test/quote/tok", trackingPixelUrl: "https://crm.example.test/api/track/tok.gif", company, ...over } as Parameters<typeof buildQuoteEmail>[0]);
const ids = (s: EmailSegment[], which: number[]) => new Set(which.map((i) => s[i].id!));
const scheduled = (segments = roundTrip()) => buildCancellationScheduledEmail({ customerFirstName: "Alexandra", agentFullName: "Tom Agent", agent, segments, cancelledSegmentIds: ids(segments, [3]), cancellationFee: 175, currency: "USD", viewDealUrl: "https://crm.example.test/quote/tok", company });
const confirmed = (segments = roundTrip()) => buildCancellationConfirmedEmail({ customerFirstName: "Alexandra", agentFullName: "Tom Agent", agent, segments, cancelledSegmentIds: ids(segments, [3]), company });
const confirmation = (over: Record<string, unknown> = {}) =>
  buildBookingConfirmationEmail({ customerFirstName: "Alexandra", agent, bookingReference: "BFT-1", segments: roundTrip(), pricing, paymentMethods: [{ cardBrand: "Visa", last4: "4242", expiryMonth: 8, expiryYear: 2029, amountAllocated: 9667.6 }], paymentPaid: true, passengers, contactName: "Alexandra Whitfield", contactEmail: "a@example.test", contactPhone: "+1 555 222 3333", confirmations: [{ id: "c1", airlineName: "Lufthansa", confirmationNumber: "LH7K2M", eTicketNumbers: ["220-1234567890"] }], company, ...over } as Parameters<typeof buildBookingConfirmationEmail>[0]);
const signed = () => buildBookingSignedNotificationEmail({ bookingReference: "BFT-1", customerFullName: "Alexandra Whitfield", contactEmail: "a@example.test", contactPhone: "1", signedName: "Alexandra Whitfield", signedAt: new Date("2026-12-19T16:12:00Z"), ipAddress: null, segments: roundTrip(), passengers, pricing, paymentMethods: [], paymentPaid: false, bookingUrl: "https://crm.example.test/b/1", company });
const sale = (label?: "EXCHANGE" | "CANCELLATION") => buildBookingProfitNotificationEmail({ agentFullName: "Tom Agent", agentLocation: null, hireAgeCompact: null, profit: 100, destination: "Singapore, Singapore", currency: "USD", bookingReference: "BFT-1", passengerCount: 2, ticketBookingCost: 900, sellingCost: 1000, segments: roundTrip(), company, transactionLabel: label });
const text = (html: string) => htmlToPlainText(html).replace(/\s+/g, " ");

const CUSTOMER = [
  ["new quote", () => quote()],
  ["exchange quote", () => quote({ originalItinerarySegments: [seg()] })],
  ["cancellation notice", () => scheduled()],
  ["cancellation confirmation", () => confirmed()],
  ["booking / airline confirmation", () => confirmation()],
  ["exchange booking confirmation", () => confirmation({ exchange: { exchangeFee: 150, fareDifference: 320.5, currency: "USD" } })],
] as const;
const INTERNAL = [
  ["booking form signed notification", () => signed()],
  ["new sale notification", () => sale()],
  ["new sale notification (exchange)", () => sale("EXCHANGE")],
  ["new sale notification (cancellation)", () => sale("CANCELLATION")],
] as const;

describe.each([...CUSTOMER, ...INTERNAL])("the %s uses the shared itinerary component", (_name, build) => {
  it("shows every leg as a navy bar over a white card with large airport codes, the blue accent line and a dashed connection strip", () => {
    const html = build().html;
    expect(html).toContain(`bgcolor="${CORPORATE.navy}"`);
    expect(html).toContain(`border-left:3px solid ${CORPORATE.accent}`);
    expect(html).toContain("font-size:24px"); // the airport code, the largest item of a leg (36px, then 32px; 24px since the 21 Dec 2026 type review)
    expect(html).toContain("ct-seg-row");
    expect(html).toContain("Flight duration");
    expect(html).toContain("border-top:1px dashed");
    const t = text(html);
    expect(t).toContain("Flight 1 · JFK → SIN");
    expect(t).toContain("Flight 2 · SIN → JFK");
    expect(t).toContain("total journey time");
    expect(t).toContain("Connection — 2h 50m layover in Frankfurt");
    expect(t).toContain("John F. Kennedy International Airport");
  });
});

describe.each(CUSTOMER)("the customer-facing %s uses the approved page", (_name, build) => {
  it("has the navy header with the white logo, the light blue band, a separate white signature section and the navy footer", () => {
    const html = build().html;
    expect(html).toContain(`bgcolor="${CORPORATE.page}"`);
    expect(html).toContain(`bgcolor="${CORPORATE.band}"`);
    expect(html.match(new RegExp(`bgcolor="${CORPORATE.navy}"`, "g"))!.length).toBeGreaterThanOrEqual(4); // header, footer, and at least two leg bars
    expect(html).toContain(`src="${company.logoEmailOnDarkUrl}"`); // the white logo on navy
    expect(html).toContain(`width="${CORPORATE_LOGO.header.width}" height="${CORPORATE_LOGO.header.height}"`);
    expect(html).toContain(`src="${company.logoEmailUrl}"`); // the ordinary logo in the signature
    expect(html).toContain(`width="${CORPORATE_LOGO.signature.width}" height="${CORPORATE_LOGO.signature.height}"`);
    expect(html.match(/object-fit:contain/g)?.length).toBeGreaterThanOrEqual(2); // never stretched
    const t = text(html);
    expect(t).toContain("Best regards, Tom Agent +1 555 111 2222");
    expect(html).toContain('href="mailto:tom@example.test"');
    expect(t).toContain("Test Travel Co test.example.com (https://test.example.com) · +1 555 000 0000");
    expect(html.lastIndexOf("Test Travel Co")).toBeGreaterThan(html.indexOf("Best regards,")); // footer after the signature
  });
});

describe("the logo in the header", () => {
  const withCompany = (over: Partial<ResolvedCompanyBranding>) => quote({ company: { ...company, ...over } }).html;
  it("is the light version on navy when there is one", () => {
    expect(withCompany({})).toContain(`src="${company.logoEmailOnDarkUrl}"`);
  });
  it("is the ordinary logo on a white plate when it cannot be made light", () => {
    const html = withCompany({ logoEmailOnDarkUrl: null });
    expect(html).toMatch(/bgcolor="#ffffff" style="background:#ffffff; border-radius:6px; padding:8px 12px;"><img src="https:\/\/test\.example\.com\/logo-email\.png"/);
  });
  it("is the company name in white when there is no logo at all", () => {
    const html = withCompany({ logoEmailUrl: null, logoEmailOnDarkUrl: null });
    expect(html).not.toContain("<img src=\"https://test.example.com/logo");
    expect(html).toMatch(/color:#ffffff; letter-spacing:-0.01em;">Test Travel Co<\/span>/);
  });
});

describe("makeLogoOnDark", () => {
  const png = async (w: number, h: number, paint: (x: number, y: number) => [number, number, number, number]) => {
    const sharp = (await import("sharp")).default;
    const data = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(paint(x, y), (y * w + x) * 4);
    return sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  };
  const pixel = async (buf: Buffer, x: number, y: number) => {
    const sharp = (await import("sharp")).default;
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const i = (y * info.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };

  it("turns dark pixels white, keeps a gold accent and the transparency", async () => {
    const src = await png(120, 60, (x, y) => (y >= 20 && y < 40 && x >= 10 && x < 80 ? [15, 42, 74, 255] : y >= 44 && y < 48 && x >= 10 && x < 80 ? [201, 169, 110, 255] : [0, 0, 0, 0]));
    const out = (await makeLogoOnDark(src))!;
    expect(out).not.toBeNull();
    expect(await pixel(out, 20, 30)).toEqual([255, 255, 255, 255]);
    expect(await pixel(out, 20, 45)).toEqual([201, 169, 110, 255]);
    expect((await pixel(out, 2, 2))[3]).toBe(0);
  });

  it("leaves a logo with a solid backdrop, and a mostly light logo, alone (returns null: the plate is used instead)", async () => {
    expect(await makeLogoOnDark(await png(120, 60, () => [255, 255, 255, 255]))).toBeNull();
    expect(await makeLogoOnDark(await png(120, 60, (x, y) => (y > 20 && y < 40 && x > 10 && x < 80 ? [250, 220, 120, 255] : [0, 0, 0, 0])))).toBeNull();
    expect(await makeLogoOnDark(Buffer.from("not an image"))).toBeNull();
  });
});

describe("the new and exchange quote e-mails", () => {
  it("keep every field the previous layout showed", () => {
    const html = quote().html;
    const t = text(html);
    expect(t).toContain("Hello, Alexandra Whitfield,");
    expect(t).toContain("the itinerary below is the best option based on your preferences");
    expect(t).toContain("Let Tom know if this works for you");
    expect(t).toContain("Trip Summary New York (JFK) → Singapore (SIN) Round trip · 4 passengers");
    expect(t).toContain("Flight Itinerary");
    expect(t).toContain("22h 55m total journey time · 1 connection · Frankfurt");
    expect(t).toContain("26h 30m total journey time · 1 connection · Doha");
    for (const needle of ["Lufthansa LH 401", "Lufthansa LH 778", "Operated by Singapore Airlines", "Qatar Airways QR 947", "Qatar Airways QR 701", "Boeing 747-8", "BUSINESS", "Sat, May 1", "6:35 PM", "Sun, May 2 (+1 day)", "8:15 AM", "Mon, May 3 (+1 day)", "5:30 AM", "Thu, May 20", "1:15 AM", "3:45 PM", "7h 40m", "12h 25m", "7h 35m", "13h 45m", "New York", "Frankfurt", "Singapore", "Doha"]) expect(t).toContain(needle);
    expect(t).toContain("Connection — 2h 50m layover in Frankfurt");
    expect(t).toContain("Connection — 5h 10m layover in Doha");
    const order = ["Adults × 2", "Child × 1", "Infant × 1", "Taxes", "Service fee", "Gratuity", "Total", "$9,667.60"].map((s) => t.indexOf(s));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order]).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('href="https://crm.example.test/quote/tok"');
    expect(html).toContain('src="https://crm.example.test/api/track/tok.gif"');
    // the bold cabin word, and the aircraft shown separately under the duration
    expect(html).toContain('<strong style="font-weight:700;">BUSINESS</strong>');
  });

  it("show the airport name only when the data has one, and never a placeholder", () => {
    const withNames = text(quote({ segments: [seg()], tripType: "ONE_WAY" }).html);
    expect(withNames).toContain("John F. Kennedy International Airport");
    expect(withNames).toContain("Heathrow Airport");
    const without = text(quote({ segments: [seg({ departureAirportName: null, arrivalAirportName: undefined })], tripType: "ONE_WAY" }).html);
    expect(without).not.toMatch(/Airport|null|undefined/);
    expect(without).toContain("New York");
    expect(without).toContain("London");
  });

  it("keep the conditions of the conditional fields: no pixel without a URL, no empty rows, no placeholder text", () => {
    const html = quote({ trackingPixelUrl: undefined, pricing: { ...pricing, children: 0, infants: 0, taxes: 0, serviceFee: 0, gratuity: 0, total: 6360 }, segments: [seg({ aircraft: null, airlineLogoUrl: null, operatingCarrierLabel: null })], tripType: "ONE_WAY", passengerCount: 1 }).html;
    const t = text(html);
    expect(html).not.toContain("track");
    expect(t).not.toMatch(/Child|Infant|Taxes|Service fee|Gratuity/);
    expect(t).toContain("Nonstop");
    expect(t).not.toContain("Flight 1");
    expect(t).toContain("JFK → LHR");
    expect(t).not.toMatch(/null|undefined|NaN/);
    expect(html).toContain(">BA</div>"); // the airline-code badge stands in for a missing logo
  });

  it("show the new-quote wording as before: no 'link is unique' line on a new quote, the exchange wording and line on an exchange", () => {
    expect(quote().html).not.toContain("This link is unique to you");
    const ex = quote({ originalItinerarySegments: [seg()] }).html;
    expect(ex).toContain("This is <strong>not a new booking</strong>");
    expect(ex).toContain("Proposed Exchange Itinerary");
    expect(ex).toContain("This link is unique to you — please don't forward this email.<br />Questions? Just reply and Tom will help.");
    expect(ex).not.toContain("Your Original Itinerary");
    expect(quote({ originalItinerarySegments: [seg()] }).subject).toContain("Proposed Flight Exchange");
  });

  it("render an overnight arrival with +1 day attached to its own arrival date and never for a same-day arrival", () => {
    expect(quote({ segments: [seg()], tripType: "ONE_WAY" }).html).toContain(`white-space:nowrap;">(+1 day)</span>`);
    expect(quote({ segments: [seg({ arrivalAt: toAirportDateTime("2027-06-12", "23:50"), durationMinutes: 80 })], tripType: "ONE_WAY" }).html).not.toContain("+1 day");
  });

  it("hold up with very long names and escape hostile text", () => {
    const long = "The Very Long Named International Airways Consortium of the Pacific Rim Alliance";
    const html = quote({ segments: [seg({ airlineName: long, departureAirportName: "An Extraordinarily Long International Airport Name That Goes On", arrivalCity: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch" })] }).html;
    expect(text(html)).toContain(long);
    expect(html).toContain("overflow-wrap:anywhere");
    const evil = quote({ segments: [seg({ airlineName: "<script>alert(1)</script>", departureCity: '"><img src=x onerror=alert(1)>', departureAirportName: "<b>x</b>", cabin: "Business <b>x</b>" })] }).html;
    expect(evil).not.toContain("<script>alert(1)</script>");
    expect(evil).not.toContain("<img src=x onerror");
    expect(evil).not.toContain("<b>x</b>");
    expect(evil).toContain("&lt;script&gt;");
  });

  it("keep the subject lines exactly as before", () => {
    expect(quote().subject).toBe("Your Flight Options: New York (JFK) to Singapore (SIN) and Return | Test Travel Co");
    expect(quote({ tripType: "ONE_WAY", segments: [seg()] }).subject).toBe("Your Flight Option: New York (JFK) to London (LHR) | Test Travel Co");
  });
});

describe("the cancellation e-mails", () => {
  it("keep every cancellation-specific element, with the cancelled segment marked and the rest of the itinerary shown normally", () => {
    const n = scheduled();
    const tn = text(n.html);
    for (const needle of ["Cancellation Notice — Going to Be Cancelled", "not been cancelled yet", "1 of 4 flight segments scheduled for cancellation", "A cancellation fee of $175.00 may apply.", "Scheduled for Cancellation", "It has not been cancelled yet.", "Review & Confirm Cancellation", "Questions? Just reply and Tom will help.", "Lufthansa LH 401"]) expect(tn).toContain(needle);
    expect(n.html).toContain('href="https://crm.example.test/quote/tok"');
    expect(n.html.match(/Scheduled for Cancellation/g)).toHaveLength(1);
    expect(n.subject).toBe("Cancellation Requested — Please Confirm 1 Flight Segment | Test Travel Co");

    const c = confirmed();
    const tc = text(c.html);
    for (const needle of ["Cancellation Completed", "1 of 4 flight segments cancelled", "Cancellation Confirmed", "This flight segment has been cancelled and is no longer part of your active itinerary.", "Questions? Just reply and Tom will help."]) expect(tc).toContain(needle);
    expect(tc).not.toContain("Review & Confirm Cancellation");
    expect(c.html.match(/Cancellation Confirmed<\/p>/g)).toHaveLength(1);
    expect(c.subject).toBe("Cancellation Confirmed — 1 Flight Segment | Test Travel Co");
  });

  it("never claim a cancellation has happened in the notice, nor leave the fee out when none applies", () => {
    expect(text(scheduled().html)).not.toMatch(/has been cancelled|Cancellation Completed|Cancellation Confirmed/);
    const noFee = buildCancellationScheduledEmail({ customerFirstName: "A", agentFullName: "Tom Agent", agent, segments: roundTrip(), cancelledSegmentIds: ids(roundTrip(), [3]), viewDealUrl: "https://x.test", company });
    expect(text(noFee.html)).not.toContain("cancellation fee");
  });
});

describe("the booking confirmation keeps its own content inside the new design", () => {
  it("keeps the confirmation numbers, e-tickets, passengers, contact, payment and exchange summary", () => {
    const t = text(confirmation().html);
    for (const needle of ["Booking Confirmed", "Hi Alexandra,", "Airline Confirmation", "Lufthansa — Confirmation: LH7K2M", "E-ticket: 220-1234567890", "Flight Itinerary", "Passenger 1 · Adult First name Mary Ann Last name O'Neil-Smith Gender Female Date of birth May 2, 1975", "Contact", "Alexandra Whitfield", "Email · a@example.test", "Phone · +1 555 222 3333", "Payment", "Card on file", "Visa •••• 4242 · Expires 08/29", "Payment Status", "PAID", "Thank you for choosing Test Travel Co."]) expect(t).toContain(needle);
    const ex = text(confirmation({ exchange: { exchangeFee: 150, fareDifference: -50, currency: "USD" } }).html);
    expect(ex).toContain("Exchange Confirmed");
    expect(ex).toContain("Exchange Summary");
    expect(ex).toContain("-$50.00");
    expect(ex).toContain("$100.00");
    expect(ex).not.toContain("$-50.00");
    const pending = text(confirmation({ confirmations: [], paymentPaid: false }).html);
    expect(pending).toContain("We are currently working on your ticket issuance");
    expect(pending).toContain("PENDING");
    expect(pending).not.toContain("Airline Confirmation");
  });

  it("never mentions a PNR and keeps the cabin words unbolded", () => {
    const html = confirmation().html;
    expect(html.toLowerCase()).not.toContain("pnr");
    expect(html).not.toContain('<strong style="font-weight:700;">');
  });
});

describe("the internal notifications keep their own page and content", () => {
  it("keep the internal header and footer, the staff-only content and the old logo placement", () => {
    for (const [, build] of INTERNAL) {
      const html = build().html;
      expect(html).toContain("Internal CRM Notification");
      expect(html).toContain("internal notification, not seen by any customer");
      expect(html).not.toContain(`bgcolor="${CORPORATE.page}"`); // the customer page is not used
    }
    const t = text(signed().html);
    expect(t).toContain("Booking Form Signed");
    expect(t).toContain("Signed name: Alexandra Whitfield");
    expect(text(sale("EXCHANGE").html)).toContain("EXCHANGE");
    expect(text(sale("CANCELLATION").html)).toContain("CANCELLATION");
    expect(text(sale().html)).not.toMatch(/EXCHANGE|CANCELLATION/);
  });
});

describe("one itinerary component, one quote path", () => {
  it("is the only layout used for quote e-mails: sendQuote goes through buildQuoteEmail, and replacing a link sends nothing", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../actions/quotes.ts"), "utf8");
    expect(src.match(/buildQuoteEmail\(/g)).toHaveLength(1);
    const replace = src.slice(src.indexOf("export async function replaceQuoteLink"), src.indexOf("export async function deleteDraftQuote"));
    expect(replace).not.toMatch(/sendEmail|buildQuoteEmail|sendViaGmail/);
  });

  it("has no second copy of the itinerary markup: every e-mail goes through renderItineraryBlocks", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../templates.ts"), "utf8");
    expect(src.match(/renderItineraryBlocks\(/g)!.length).toBe(6); // quote, 2 cancellation, booking confirmation, booking signed, new sale
    expect(src).not.toContain("renderItineraryHtml");
    expect(src).not.toContain("renderSegmentRow");
  });
});

describe("sticking to what classic Outlook, Gmail and Apple Mail all render", () => {
  it.each(CUSTOMER)("the %s: tables, inline styles, sized images with alt text, a fixed-width wrapper for Outlook", (_name, build) => {
    const html = build().html;
    expect(html).not.toMatch(/position\s*:\s*(absolute|fixed)|float\s*:|background-image|url\(|@import|calc\(|rgba?\(|<video|<iframe|<form|<link\b|<svg|<script|@font-face|display\s*:\s*(flex|grid)|var\(--/i);
    expect(html.match(/<table(?![^>]*role="presentation")[^>]*>/g) ?? []).toEqual([]);
    for (const img of html.match(/<img\b[^>]*>/g) ?? []) {
      expect(img).toMatch(/\swidth="\d+"/);
      expect(img).toMatch(/\sheight="\d+"/);
      expect(img).toMatch(/\salt="/);
    }
    expect(html.match(/<!--\[if mso\]><table[^>]*width="640"/g)).toHaveLength(1);
    expect(html.match(/<!--\[if mso\]><\/td><\/tr><\/table><!\[endif\]-->/g)).toHaveLength(1);
    expect(html).toContain("@media only screen and (max-width: 480px)");
    expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
    const widths = [...html.matchAll(/(?:\swidth="|[;"\s]width:)(\d{3,4})(?:px|")/g)].map((m) => Number(m[1]));
    expect(Math.max(0, ...widths)).toBeLessThanOrEqual(640);
  });
});

describe("the palette keeps its text readable", () => {
  it.each([
    ["body text on the band", CORPORATE.body, CORPORATE.band, 7],
    ["body text on white", CORPORATE.body, CORPORATE.panel, 7],
    ["muted text on the band", CORPORATE.muted, CORPORATE.band, 4.5],
    ["muted text on white", CORPORATE.muted, CORPORATE.panel, 4.5],
    ["faint text on the band", CORPORATE.faint, CORPORATE.band, 4.5],
    ["faint text on white", CORPORATE.faint, CORPORATE.panel, 4.5],
    ["blue accent on the band", CORPORATE.accent, CORPORATE.band, 4.5],
    ["blue accent on white", CORPORATE.accent, CORPORATE.panel, 4.5],
    ["cabin chip text on its chip", CORPORATE.chipFg, CORPORATE.chipBg, 4.5],
    ["button label on the navy button", "#ffffff", CORPORATE.navy, 7],
    ["header label on navy", CORPORATE.onNavyMuted, CORPORATE.navy, 4.5],
    ["footer text on navy", CORPORATE.onNavyMuted, CORPORATE.navy, 4.5],
    ["leg-bar detail on navy", CORPORATE.onNavyBar, CORPORATE.navy, 4.5],
  ])("%s", (_n, fg, bg, min) => {
    expect(contrastRatio(fg, bg) ?? 0).toBeGreaterThanOrEqual(min);
  });
});

describe("the plain-text version of an itinerary e-mail", () => {
  it("keeps each flight's small fields together on consecutive lines and still carries everything", () => {
    const t = htmlToPlainText(quote().html);
    expect(t).toMatch(/JFK\nNew York\nJohn F\. Kennedy International Airport\nSat, May 1\n6:35 PM\nFlight duration\n7h 40m/);
    expect(t).toMatch(/FRA\nFrankfurt\nFrankfurt Airport\nSun, May 2 \(\+1 day\)\n8:15 AM/);
    expect(t).toContain("↪ Connection — 2h 50m layover in Frankfurt");
    expect(t).toMatch(/Adults × 2\s+\$6,360\.00/);
    expect(t).toContain("View Deal (https://crm.example.test/quote/tok)");
    expect(t).toContain("Best regards,\nTom Agent\n+1 555 111 2222");
    expect(t).not.toMatch(/\n{3,}/);
    expect(t.split("\n").length).toBeLessThan(160); // compact: the previous layout needed far more lines
  });
});

const MSG_UNSUB = "https://app.example.test/api/public/sequence-unsubscribe?enrollment=enr-9";
const MKT_UNSUB = "https://app.example.test/api/public/unsubscribe?token=tok_123";
const LONG_PARAGRAPHS = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: thank you for your patience while I compared the options for your trip. ${"Supercalifragilistic".repeat(i === 3 ? 12 : 1)}`).join("\n\n");
const manualShort = () => buildSequenceEmail({ subject: "Following up", bodyText: "Hi Alexandra,\n\nThanks for your time today. I will send two options tomorrow.\n\nSpeak soon.", agent, company });
const manualLong = () => buildSequenceEmail({ subject: "Your options", bodyText: `Hi Alexandra,\n\n${LONG_PARAGRAPHS}\n\nThings to know:\n- Fares change daily\n- Names must match passports\n\nDetails: https://www.example.test/quote/abc123`, agent, company });
const sequenceStep = () => buildSequenceEmail({ subject: "Three things to check", bodyText: "", bodyHtml: "<h2>Three things to check</h2><p>Hi Alexandra,</p><ul><li>Passport valid for six months</li><li>Names as printed</li></ul><p><a href=\"https://www.example.test/itinerary\">Review my itinerary</a></p>", agent, company, unsubscribeUrl: MSG_UNSUB });
const marketingMail = () => buildMarketingCampaignEmail({ subject: "Spring fares are in", htmlContent: "<p>New fares this month:</p><ul><li>Business class to Asia</li><li>Flexible changes</li></ul><p><a href=\"https://www.example.test/spring\">Request your options</a></p>", unsubscribeUrl: MKT_UNSUB, company });
const MESSAGES = [
  ["manual one-to-one e-mail (short)", manualShort],
  ["manual one-to-one e-mail (long, with a list and a link)", manualLong],
  ["sequence e-mail", sequenceStep],
  ["marketing e-mail", marketingMail],
] as const;

describe.each(MESSAGES)("the %s uses the same approved page as the itinerary e-mails", (_name, build) => {
  it("has the navy header with the white logo, the light blue band, the navy footer and the Outlook wrapper", () => {
    const html = build().html;
    expect(html).toContain(`bgcolor="${CORPORATE.page}"`);
    expect(html).toContain(`bgcolor="${CORPORATE.band}"`);
    expect(html.match(new RegExp(`bgcolor="${CORPORATE.navy}"`, "g"))!.length).toBe(2); // header and footer
    expect(html).toContain(`src="${company.logoEmailOnDarkUrl}"`);
    expect(html).toContain(`width="${CORPORATE_LOGO.header.width}" height="${CORPORATE_LOGO.header.height}"`);
    expect(html).toContain("max-width:640px");
    expect(html.match(/<!--\[if mso\]><table[^>]*width="640"/g)).toHaveLength(1);
    expect(html).toContain("table-layout:fixed;");
    expect(html).toContain("@media only screen and (max-width: 480px)");
    const t = text(html);
    expect(t).toContain("Test Travel Co test.example.com (https://test.example.com) · +1 555 000 0000"); // footer
    expect(html).not.toMatch(/position\s*:\s*(absolute|fixed)|float\s*:|background-image|url\(|@import|<script|@font-face|display\s*:\s*(flex|grid)|var\(--/i);
    expect(html.match(/<table(?![^>]*role="presentation")[^>]*>/g) ?? []).toEqual([]);
    for (const img of html.match(/<img\b[^>]*>/g) ?? []) {
      expect(img).toMatch(/\swidth="\d+"/);
      expect(img).toMatch(/\sheight="\d+"/);
      expect(img).toMatch(/\salt="/);
    }
    expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
  });

  it("falls back to the ordinary logo on a white plate, or the company name, exactly as the itinerary e-mails do", () => {
    const plate = (build === manualShort ? buildSequenceEmail({ subject: "s", bodyText: "Hi", agent, company: { ...company, logoEmailOnDarkUrl: null } }) : build()).html;
    if (build === manualShort) expect(plate).toMatch(/bgcolor="#ffffff" style="background:#ffffff; border-radius:6px; padding:8px 12px;"><img src="https:\/\/test\.example\.com\/logo-email\.png"/);
    const none = buildSequenceEmail({ subject: "s", bodyText: "Hi", agent, company: { ...company, logoEmailUrl: null, logoEmailOnDarkUrl: null } }).html;
    expect(none).not.toContain("<img");
    expect(none).toMatch(/letter-spacing:-0.01em;">Test Travel Co<\/span>/);
  });
});

describe("what each ordinary message keeps", () => {
  it("manual e-mail: the author's paragraphs, line breaks, list lines and link, the signature section with the agent, and no unsubscribe", () => {
    const html = manualLong().html;
    const t = text(html);
    for (const needle of ["Hi Alexandra,", "Paragraph 1:", "Paragraph 12:", "Things to know:", "- Fares change daily", "- Names must match passports", "https://www.example.test/quote/abc123"]) expect(t).toContain(needle);
    expect(html).toContain('<a href="https://www.example.test/quote/abc123"');
    expect(html).toContain("Things to know:<br/>- Fares change daily<br/>- Names must match passports");
    expect(html).toContain("overflow-wrap:anywhere"); // a 240-character unbroken word cannot push the layout wider
    expect(t).toContain("Best regards, Tom Agent +1 555 111 2222");
    expect(html).toContain('href="mailto:tom@example.test"');
    expect(html).toContain(`width="${CORPORATE_LOGO.signature.width}" height="${CORPORATE_LOGO.signature.height}"`);
    expect(html).not.toMatch(/Unsubscribe|You are receiving this message/);
    expect(html).not.toContain("<h1");
    expect(manualShort().subject).toBe("Following up");
  });

  it("manual e-mail with no sending agent: the company's own name and phone in the signature, and no mailto", () => {
    const html = buildSequenceEmail({ subject: "s", bodyText: "Hello", company }).html;
    expect(text(html)).toContain("Best regards, Test Travel Co +1 555 000 0000");
    expect(html).not.toContain("mailto:");
  });

  it("sequence e-mail: the editor's HTML inside the message area, NO personal signature, and the company footer with the working one-click unsubscribe", () => {
    const html = sequenceStep().html;
    const t = text(html);
    for (const needle of ["Three things to check", "Hi Alexandra,", "Passport valid for six months", "Review my itinerary (https://www.example.test/itinerary)"]) expect(t).toContain(needle);
    // an automated marketing message is from the company: no agent name, sign-off, direct line or address
    for (const personal of ["Best regards", "Tom Agent", agent.email, agent.phone]) expect(html, personal).not.toContain(personal);
    expect(html).toContain(`href="${MSG_UNSUB}"`);
    expect(t).toContain("You are receiving this message following your travel enquiry with Test Travel Co. Don't want these updates? Unsubscribe (" + MSG_UNSUB + ").");
    expect(t).toContain("Fares vary by route, travel dates, and availability.");
    // a one-to-one e-mail with the same body is the opposite: the agent's signature, no unsubscribe line and no fares disclaimer
    const personal = buildSequenceEmail({ subject: "s", bodyText: "x", agent, company }).html;
    expect(personal).not.toContain("Unsubscribe");
    expect(personal).not.toContain("Fares vary");
    expect(text(personal)).toContain("Tom Agent");
    // an explicit variant still overrides the inference
    expect(buildSequenceEmail({ subject: "s", bodyText: "x", agent, company, unsubscribeUrl: MSG_UNSUB, variant: "personal" }).html).not.toContain("Unsubscribe");
  });

  it("marketing e-mail: the subject as the headline (without the [TEST] marker), the author's HTML with its list and button, no signature section, the unsubscribe notice in the footer", () => {
    const m = buildMarketingCampaignEmail({ subject: "[TEST] Spring fares are in", htmlContent: "<p>New fares:</p><ul><li>Business class to Asia</li></ul><p><a href=\"https://www.example.test/spring\">Request your options</a></p>", unsubscribeUrl: MKT_UNSUB, company });
    expect(m.subject).toBe("[TEST] Spring fares are in");
    expect(m.html).toMatch(/<h1 class="ct-hero-title"[^>]*>Spring fares are in<\/h1>/);
    const t = text(m.html);
    expect(t).toContain("Business class to Asia");
    expect(m.html).toContain('class="ct-btn-link"'); // the lone link became a button
    expect(m.html).not.toContain("Best regards");
    expect(m.html).not.toContain("mailto:");
    expect(m.html).not.toMatch(/border-top:1px solid #d9e0ea; text-align:left/); // no signature section
    expect(t).toContain("You are receiving this message because you subscribed to updates from Test Travel Co. Don't want these updates? Unsubscribe (" + MKT_UNSUB + ").");
    expect(t).toContain("Fares vary by route, travel dates, and availability.");
    expect(m.html).toContain(`href="${MKT_UNSUB}"`);
    const hostile = buildMarketingCampaignEmail({ subject: '<script>alert(1)</script> "Offer"', htmlContent: "<p>x</p>", unsubscribeUrl: MKT_UNSUB, company }).html;
    expect(hostile).not.toContain("<script>alert(1)</script>");
    expect(hostile).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("each plain-text part carries the message, the links, the signature and the unsubscribe address", () => {
    const manual = htmlToPlainText(manualLong().html);
    expect(manual).toContain("Things to know:\n- Fares change daily\n- Names must match passports");
    expect(manual).toContain("https://www.example.test/quote/abc123");
    expect(manual).toContain("Best regards,\nTom Agent\n+1 555 111 2222");
    expect(manual).not.toMatch(/\n{3,}/);
    const seq = htmlToPlainText(sequenceStep().html);
    expect(seq).toMatch(/Three things to check\n\nHi Alexandra,/);
    expect(seq).toMatch(/- Passport valid for six months\n- Names as printed/);
    expect(seq).toContain("Unsubscribe (" + MSG_UNSUB + ")");
    const mkt = htmlToPlainText(marketingMail().html);
    expect(mkt).toMatch(/^Spring fares are in\n/);
    expect(mkt).toContain("Request your options (https://www.example.test/spring)");
    expect(mkt).toContain("Unsubscribe (" + MKT_UNSUB + ")");
    expect(mkt).not.toMatch(/\n{3,}/);
  });
});

// The real send path with a real itinerary e-mail: both text/plain and text/html in one multipart/alternative message.
const connections = new Map<string, Record<string, unknown>>();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    gmailConnection: {
      findUnique: vi.fn(async ({ where }: { where: { accountId: string } }) => connections.get(where.accountId) ?? null),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    account: { findUnique: vi.fn(async () => ({ status: "ACTIVE" })) },
  },
}));
vi.mock("@/server/security/gmail-token-encryption", () => ({ decryptRefreshToken: (v: string) => v.replace(/^ENC:/, "") }));
vi.mock("@/server/auth/google-config", () => ({ getGoogleClientId: () => "cid", getGoogleClientSecret: () => "sec" }));
const getAccessToken = vi.fn();
vi.mock("google-auth-library", () => ({ OAuth2Client: vi.fn().mockImplementation(function () { return { setCredentials: vi.fn(), getAccessToken }; }) }));
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

describe("sending an itinerary e-mail (mocked Gmail API, nothing is delivered)", () => {
  beforeEach(() => {
    connections.clear();
    connections.set("acct-1", { accountId: "acct-1", googleEmail: "agent@example.test", scopes: ["https://www.googleapis.com/auth/gmail.send"], encryptedRefreshToken: "ENC:r", status: "CONNECTED" });
    getAccessToken.mockResolvedValue({ token: "t" });
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: "m1" }) });
  });

  it.each([...CUSTOMER, ...INTERNAL])("the %s goes out as multipart/alternative with its itinerary in both parts", async (_name, build) => {
    const { sendViaGmail } = await import("../gmail-send");
    const { subject, html } = build();
    await sendViaGmail({ accountId: "acct-1", to: "c@example.test", subject, html });
    const raw = Buffer.from(JSON.parse(fetchMock.mock.calls[0][1].body).raw, "base64url").toString("utf8");
    expect(raw).toMatch(/Content-Type: multipart\/alternative/);
    const plainStart = raw.search(/Content-Type: text\/plain/);
    const htmlStart = raw.search(/Content-Type: text\/html/);
    expect(plainStart).toBeGreaterThan(-1);
    expect(htmlStart).toBeGreaterThan(plainStart);
    const plainPart = raw.slice(plainStart, htmlStart);
    expect(plainPart).toContain("LH 401");
    expect(plainPart).toContain("Frankfurt");
    expect(plainPart).not.toMatch(/<table|style=/);
  });
});

describe("airport names reach the e-mail from the database shape", () => {
  const rawSegment = (name?: string | null) => ({
    id: "s1", flightNumber: "100", bookingClass: "Y", cabin: "ECONOMY", departureAt: new Date("2027-05-01T10:00:00Z"), arrivalAt: new Date("2027-05-01T18:00:00Z"), durationMinutes: 480,
    airlineCodeRaw: "BA", connectionType: null, airline: { name: "British Airways", iata: "BA", icao: "BAW", logoUrl: null }, aircraftType: null, aircraftRaw: null, operatingCarrierName: null,
    departureAirport: { iata: "LHR", city: "London", name, timezone: "Europe/London" }, arrivalAirport: { iata: "JFK", city: "New York", name: name === undefined ? undefined : "John F. Kennedy International Airport", timezone: "America/New_York" }, isExtraLeg: false,
  });

  it("maps the Airport table's name onto the segment, and leaves it empty when the row has none", async () => {
    const { toEmailSegments } = await import("../segment-mapper");
    const [withName] = toEmailSegments([rawSegment("Heathrow Airport")]);
    expect(withName.departureAirportName).toBe("Heathrow Airport");
    expect(withName.arrivalAirportName).toBe("John F. Kennedy International Airport");
    const [without] = toEmailSegments([rawSegment(undefined)]);
    expect(without.departureAirportName).toBeNull();
    expect(without.arrivalAirportName).toBeNull();
    expect(text(quote({ segments: [withName], tripType: "ONE_WAY" }).html)).toContain("Heathrow Airport");
    expect(text(quote({ segments: [without], tripType: "ONE_WAY" }).html)).not.toMatch(/Airport/);
  });
});

describe("sending the ordinary messages (mocked Gmail API, nothing is delivered)", () => {
  beforeEach(() => {
    connections.clear();
    connections.set("acct-1", { accountId: "acct-1", googleEmail: "agent@example.test", scopes: ["https://www.googleapis.com/auth/gmail.send"], encryptedRefreshToken: "ENC:r", status: "CONNECTED" });
    getAccessToken.mockResolvedValue({ token: "t" });
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: "m1" }) });
  });

  it.each(MESSAGES)("the %s goes out as multipart/alternative, plain text first, with its message in both parts", async (_name, build) => {
    const { sendViaGmail } = await import("../gmail-send");
    const { subject, html } = build();
    await sendViaGmail({ accountId: "acct-1", to: "c@example.test", subject, html });
    const raw = Buffer.from(JSON.parse(fetchMock.mock.calls[0][1].body).raw, "base64url").toString("utf8");
    expect(raw).toMatch(/Content-Type: multipart\/alternative/);
    const plainStart = raw.search(/Content-Type: text\/plain/);
    const htmlStart = raw.search(/Content-Type: text\/html/);
    expect(plainStart).toBeGreaterThan(-1);
    expect(htmlStart).toBeGreaterThan(plainStart);
    const plainPart = raw.slice(plainStart, htmlStart);
    expect(plainPart).not.toMatch(/<table|style=/);
    expect(plainPart).toMatch(/Alexandra|Spring fares/);
  });

  it("a caller-supplied text part still wins over the derived one", async () => {
    const { sendViaGmail } = await import("../gmail-send");
    const { subject, html } = manualShort();
    await sendViaGmail({ accountId: "acct-1", to: "c@example.test", subject, html, text: "the caller's own plain text" });
    const raw = Buffer.from(JSON.parse(fetchMock.mock.calls[0][1].body).raw, "base64url").toString("utf8");
    expect(raw).toContain("the caller's own plain text");
  });
});

// 21 Dec 2026: every customer-facing e-mail links the company's Privacy Policy under the company line, in the HTML and in the plain-text part, once, and only for the company
// that publishes one. The builders read the `company` fixture when called, so these set it to Business Flights Travel and put it back.
describe("the Privacy Policy sentence", () => {
  const POLICY = "https://www.businessflights.travel/privacy-policy";
  const SENTENCE = "For more information about how we handle your personal information, please see our Privacy Policy";
  const original = { name: company.name, website: company.website };
  const asBusinessFlights = () => Object.assign(company, { name: "Business Flights Travel", website: "https://www.businessflights.travel" });
  const restore = () => Object.assign(company, original);
  const MARKETING: Array<[string, () => { html: string }]> = [["sequence e-mail", sequenceStep], ["marketing e-mail", marketingMail]];
  const ORDINARY: Array<[string, () => { html: string }]> = [...CUSTOMER.map(([name, build]): [string, () => { html: string }] => [name, build]), ["short manual e-mail", manualShort], ["long manual e-mail", manualLong]];
  const ALL = [...ORDINARY, ...MARKETING];
  const count = (s: string, needle: string) => s.split(needle).length - 1;

  it.each(ORDINARY)("is in the %s: one working link in the HTML, the sentence and the address once in the plain text", (_name, build) => {
    asBusinessFlights();
    try {
      const html = build().html;
      expect(count(html, `href="${POLICY}"`)).toBe(1);
      expect(html).toContain(">Privacy Policy</a>");
      const plain = htmlToPlainText(html).replace(/\s+/g, " ");
      expect(plain).toContain(SENTENCE);
      expect(count(plain, POLICY)).toBe(1);
      // the existing footer facts and, where it belongs, the unsubscribe link are still there
      expect(plain).toContain("Business Flights Travel");
    } finally {
      restore();
    }
  });

  it.each(MARKETING)("the %s has the policy in its footer's legal line (link once, address once in the plain text) instead of the sentence", (_name, build) => {
    asBusinessFlights();
    try {
      const html = build().html;
      expect(count(html, `href="${POLICY}"`)).toBe(1);
      expect(html).not.toContain(SENTENCE);
      const plain = htmlToPlainText(html).replace(/\s+/g, " ");
      expect(count(plain, POLICY)).toBe(1);
    } finally {
      restore();
    }
  });

  it("marketing and sequence e-mails keep their unsubscribe link beside it", () => {
    asBusinessFlights();
    try {
      for (const build of [sequenceStep, marketingMail]) {
        const html = build().html;
        expect(html).toContain("Unsubscribe");
        expect(html).toContain(`href="${POLICY}"`);
      }
    } finally {
      restore();
    }
  });

  it.each(ALL)("is left out of the %s for a company with no policy of its own", (_name, build) => {
    const html = build().html; // the fixture's own "Test Travel Co"
    expect(html).not.toContain(POLICY);
    expect(html).not.toContain(SENTENCE);
  });

  it.each(ORDINARY)("the %s is not a marketing e-mail: no fares disclaimer, no unsubscribe line, no 'following your travel enquiry' notice", (_name, build) => {
    asBusinessFlights();
    try {
      expect(build().html).not.toMatch(/Fares vary by route|Don't want these updates|>Unsubscribe<|following your travel enquiry/);
    } finally {
      restore();
    }
  });

  it("is not added twice when the message already links the policy", () => {
    asBusinessFlights();
    try {
      const html = buildSequenceEmail({ subject: "s", bodyText: `Our policy is here: ${POLICY}`, agent, company }).html;
      expect(count(html, `href="${POLICY}"`)).toBe(1);
      expect(html).not.toContain(SENTENCE);
    } finally {
      restore();
    }
  });
});
