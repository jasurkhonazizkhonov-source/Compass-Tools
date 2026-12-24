import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CORPORATE_LOGO } from "../itinerary-design";
import {
  buildQuoteEmail,
  buildBookingConfirmationEmail,
  buildBookingSignedNotificationEmail,
  buildCancellationScheduledEmail,
  buildCancellationConfirmedEmail,
  type EmailPassenger,
  type EmailSegment,
} from "../templates";
import { toAirportDateTime } from "@/lib/airport-datetime";
import type { ResolvedCompanyBranding } from "@/lib/company-config";

const company: ResolvedCompanyBranding = {
  id: "c",
  name: "Test Travel Co",
  website: "https://test.example.com",
  phone: "+1 555 000 0000",
  brandColor: "#1c3a5e",
  logoEmailUrl: "https://test.example.com/logo.png",
  logoEmailOnDarkUrl: "https://test.example.com/logo-light.png",
  logoWebUrl: "https://test.example.com/logo.png",
  logoIconUrl: "https://test.example.com/icon.png",
  signatureTemplate: "Regards,\n{{first_name}}",
};
const segment = (cabin: string, over: Partial<EmailSegment> = {}): EmailSegment => ({
  id: "s1",
  airlineName: "First Choice Airways", // an airline name containing a cabin word must not be touched
  airlineCode: "FC",
  airlineLogoUrl: null,
  flightNumber: "100",
  cabin,
  bookingClass: "J",
  aircraft: "Business Jet 900",
  operatingCarrierLabel: null,
  departureAirportCode: "JFK",
  departureCity: "New York",
  arrivalAirportCode: "LHR",
  arrivalCity: "London",
  departureAt: toAirportDateTime("2027-01-10", "10:00")!,
  arrivalAt: toAirportDateTime("2027-01-10", "22:00")!,
  durationMinutes: 420,
  connectionType: null,
  ...over,
});
const pricing = { adults: 1, children: 0, infants: 0, adultPrice: 500, childPrice: 0, infantPrice: 0, taxes: 0, serviceFee: 0, gratuity: 0, total: 500 };
const agent = { fullName: "Tom Agent", email: "tom@example.test", phone: null };
const quote = (over: Record<string, unknown> = {}) => buildQuoteEmail({ customerFirstName: "Jane", customerLastName: "Doe", agentFullName: "Tom Agent", agent, tripType: "ONE_WAY", passengerCount: 1, segments: [segment("BUSINESS")], pricing, viewDealUrl: "https://crm.example.test/quote/t", company, ...over } as Parameters<typeof buildQuoteEmail>[0]).html;

const passengers: EmailPassenger[] = [
  { type: "ADULT", firstName: "Mary Ann", middleName: null, lastName: "O'Neil-Smith", gender: "FEMALE", dateOfBirth: new Date("1975-05-02T00:00:00.000Z") },
  { type: "CHILD", firstName: "José", middleName: "Łukasz de la", lastName: "Nuñez <b>", gender: null, dateOfBirth: null },
  { type: "INFANT", firstName: "李", middleName: "  ", lastName: "王", gender: "OTHER", dateOfBirth: new Date("2026-01-01T00:00:00.000Z") },
];
const confirmation = () => buildBookingConfirmationEmail({ customerFirstName: "Jane", bookingReference: "BFT-1", segments: [segment("BUSINESS")], pricing, paymentMethods: [], paymentPaid: false, passengers, contactName: "Jane Doe", contactEmail: "j@example.test", contactPhone: "1", confirmations: [], company }).html;
const signed = () => buildBookingSignedNotificationEmail({ bookingReference: "BFT-1", customerFullName: "Jane Doe", contactEmail: "j@example.test", contactPhone: "1", signedName: "Jane Doe", signedAt: new Date(), ipAddress: null, segments: [segment("BUSINESS")], passengers, pricing, paymentMethods: [], paymentPaid: false, bookingUrl: "https://crm.example.test/b/1", company }).html;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ");

describe("the sentence removed from the new itinerary e-mail", () => {
  it("is gone from a new itinerary, with the button, instructions and signature still there", () => {
    const html = quote();
    expect(html).not.toContain("This link is unique to you");
    expect(html).not.toContain("will help.");
    expect(html).toContain("View Deal");
    expect(html).toContain("complete your booking through our secure link");
    expect(html).toContain("Regards,");
  });

  it("is unchanged in the exchange proposal and the cancellation e-mails", () => {
    const exchange = quote({ originalItinerarySegments: [segment("ECONOMY")] });
    expect(exchange).toContain("This link is unique to you — please don't forward this email.<br />Questions? Just reply and Tom will help.");
    const ids = new Set(["s1"]);
    expect(buildCancellationScheduledEmail({ customerFirstName: "Jane", agentFullName: "Tom Agent", segments: [segment("BUSINESS")], cancelledSegmentIds: ids, viewDealUrl: "https://x.test", company }).html).toContain("Questions? Just reply and Tom will help.");
    expect(buildCancellationConfirmedEmail({ customerFirstName: "Jane", agentFullName: "Tom Agent", segments: [segment("BUSINESS")], cancelledSegmentIds: ids, company }).html).toContain("Questions? Just reply and Tom will help.");
  });
});

describe("cabin words in bold", () => {
  const bold = (word: string) => `<strong style="font-weight:700;">${word}</strong>`;

  it.each([
    ["ECONOMY", bold("ECONOMY")],
    ["PREMIUM ECONOMY", bold("PREMIUM ECONOMY")],
    ["Business", bold("Business")],
    ["first class", `${bold("first")} class`],
    ["Premium_Economy", bold("Premium_Economy")],
  ])("bolds only the cabin words of %s, keeping the text as written", (cabin, expected) => {
    const html = quote({ segments: [segment(cabin)] });
    // the cabin word is bold inside the cabin chip; the aircraft is shown, unbolded, under the flight duration (the approved screenshot's layout)
    expect(html).toContain(expected);
    expect(html).toContain(">Business Jet 900</div>");
    // the airline name and aircraft stay unbolded
    expect(html).not.toContain(bold("First") + " Choice");
    expect(html.split('<strong style="font-weight:700;">')).toHaveLength(2);
  });

  it("applies to the new itinerary, exchange and cancellation e-mails only", () => {
    const ids = new Set(["s1"]);
    expect(quote({ originalItinerarySegments: [segment("ECONOMY")] })).toContain(bold("BUSINESS"));
    expect(buildCancellationScheduledEmail({ customerFirstName: "J", agentFullName: "Tom A", segments: [segment("FIRST")], cancelledSegmentIds: ids, viewDealUrl: "https://x.test", company }).html).toContain(bold("FIRST"));
    expect(buildCancellationConfirmedEmail({ customerFirstName: "J", agentFullName: "Tom A", segments: [segment("ECONOMY")], cancelledSegmentIds: ids, company }).html).toContain(bold("ECONOMY"));
    expect(confirmation()).not.toContain('<strong style="font-weight:700;">');
    expect(signed()).not.toContain('<strong style="font-weight:700;">');
  });

  it("escapes a cabin label before bolding it", () => {
    const html = quote({ segments: [segment('Business <img src=x onerror="1">')] });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain(`${bold("Business")} &lt;img`);
  });
});

describe("header logo", () => {
  // 20 Dec 2026: the owner found the logo still too large, so every size came down by about 20% (it was 161x68 / 110x46 / 98x41 in the approved screenshot). The numbers are written out
  // here on purpose, so a later change of size has to be a visible decision; the proportions (aspect ratio) of the original sizes are kept, and the image is never stretched (object-fit:contain).
  it("is 128x54 in the header and 92x39 in the signature of every customer e-mail that carries an itinerary", () => {
    for (const html of [quote(), confirmation()]) {
      expect(html).toContain('width="128" height="54"');
      expect(html).toContain('width="92" height="39"'); // signature
      expect(html.match(/object-fit:contain/g)?.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("has the same size from one source: the shared constants are what the other templates use, and the proportions of the old sizes are kept", () => {
    expect(CORPORATE_LOGO.header).toEqual({ width: 128, height: 54 });
    expect(CORPORATE_LOGO.signature).toEqual({ width: 92, height: 39 });
    expect(CORPORATE_LOGO.compact).toEqual({ width: 82, height: 35 });
    const ratio = (s: { width: number; height: number }) => s.width / s.height;
    expect(Math.abs(ratio(CORPORATE_LOGO.header) - 161 / 68)).toBeLessThan(0.03);
    expect(Math.abs(ratio(CORPORATE_LOGO.signature) - 110 / 46)).toBeLessThan(0.05);
    expect(Math.abs(ratio(CORPORATE_LOGO.compact) - 98 / 41)).toBeLessThan(0.15);
  });

  it("the staff notification's own small logo uses the compact size, and no template still hard-codes an old size", () => {
    expect(signed()).toContain(`width="${CORPORATE_LOGO.compact.width}" height="${CORPORATE_LOGO.compact.height}"`);
    const src = readFileSync(path.resolve(__dirname, "..", "templates.ts"), "utf8") + readFileSync(path.resolve(__dirname, "..", "itinerary-design.ts"), "utf8");
    for (const old of ['width="161"', 'width="98"', 'width="86"', "width:161px", "width:98px", "width:86px", "width:110px"]) expect(src, old).not.toContain(old);
  });
});

describe.each([
  ["the staff 'Booking Form Signed' notification", signed],
  ["the customer's booking confirmation", confirmation],
])("passengers in %s", (_name, build) => {
  it("lists number, type, each submitted name field, gender and date of birth", () => {
    const t = text(build());
    expect(t).toContain("Passenger 1 · Adult First name Mary Ann Last name O'Neil-Smith Gender Female Date of birth May 2, 1975");
    expect(t).toContain("Passenger 2 · Child First name José Middle name Łukasz de la Last name Nuñez <b> Gender Not provided Date of birth Not provided");
    expect(t).toContain("Passenger 3 · Infant First name 李 Last name 王 Gender Other / Prefer not to say Date of birth January 1, 2026");
    expect(t).not.toContain("5/2/1975");
  });

  it("escapes what the traveller typed and shows nothing that was not asked for", () => {
    const html = build();
    expect(html).toContain("Nuñez &lt;b&gt;");
    expect(html).not.toMatch(/Known Traveler|Global Entry|Frequent/i);
  });
});

// 20 Dec 2026: the itinerary e-mails were too tall on a phone. Each flight leg stacked three full-width blocks, the staff-notification page had no phone rules for a leg at all (so its
// three columns were squeezed side by side), and the arrival date kept an inline right alignment on a phone. The layout and the content are unchanged; these pin the sizes and the rules.
describe("flight leg on a phone and on a desktop", () => {
  const legCells = (html: string) => [...html.matchAll(/<td width="34%" class="ct-seg-cell[^"]*"[\s\S]*?<\/td>/g)].map((m) => m[0]);

  it("departure and arrival use the same sizes: a 24px code, a 13px date and a 16px time, in both cells of every leg", () => {
    for (const html of [quote(), signed()]) {
      const cells = legCells(html);
      expect(cells.length).toBeGreaterThanOrEqual(2);
      for (const cell of cells) {
        expect(cell).toContain('class="ct-code" style="font-size:24px; line-height:28px;');
        expect(cell).toContain('class="ct-date" style="margin-top:6px; font-size:13px; line-height:19px;');
        expect(cell).toContain('class="ct-time" style="font-size:16px; line-height:22px;');
      }
      // the very same markup for both ends of a leg: strip what differs (the place's own text) and compare the style attributes
      const styles = (c: string) => [...c.matchAll(/style="([^"]*)"/g)].map((m) => m[1].replace(/text-align:\s*(left|right);?/g, "").replace(/\s+/g, " ").trim());
      expect(styles(cells[0])).toEqual(styles(cells[1]));
    }
  });

  it("both pages that carry an itinerary (the customer page and the staff-notification page) get the phone rules for a leg", () => {
    for (const html of [quote(), signed()]) {
      const css = html.match(/@media only screen and \(max-width: 480px\) \{[\s\S]*?\n\s*\}\n<\/style>/g)?.join("\n") ?? "";
      expect(css).toContain(".ct-seg-row .ct-seg-cell");
      expect(css).toContain("display:block !important");
      // the arrival side is left aligned like the departure side, including the blocks inside its cell (an inline right alignment would otherwise survive)
      expect(css).toContain(".ct-seg-row .ct-seg-cell-right div { text-align:left !important; }");
      // date and time on one line, duration label and value on one line: what keeps a leg short
      expect(css).toContain(".ct-date, .ct-time { display:inline-block !important;");
      expect(css).toContain(".ct-dur-label, .ct-dur-value { display:inline-block !important;");
    }
  });

  it("the phone rules use nothing the e-mail clients drop: no flexbox, grid, float or positioning", () => {
    for (const html of [quote(), signed()]) {
      const styleBlocks = (html.match(/<style>[\s\S]*?<\/style>/g) ?? []).join("\n");
      expect(styleBlocks).not.toMatch(/display\s*:\s*(flex|grid)|float\s*:|position\s*:|order\s*:|flex\s*:/i);
    }
  });

  it("every inline size in the typography is at least what stays comfortable to read (no text below 10px, body at least 14px)", () => {
    for (const html of [quote(), signed()]) {
      // (the 1px size is the hidden preheader line, which is invisible by design)
      const sizes = [...html.matchAll(/font-size:\s*([0-9.]+)px/g)].map((m) => Number(m[1])).filter((n) => n > 1);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(10);
    }
    const paragraph = quote().match(/<p style="margin:0 0 18px; font-family:[^"]*font-size:(\d+(?:\.\d+)?)px/);
    expect(paragraph).not.toBeNull();
    expect(Number(paragraph![1])).toBeGreaterThanOrEqual(14);
  });
});

// The staff-notification page is internal: the customer-facing Privacy Policy sentence does not belong on it, even for Business Flights Travel.
describe("staff notifications", () => {
  it("do not carry the customer-facing Privacy Policy sentence", () => {
    const original = { name: company.name, website: company.website };
    Object.assign(company, { name: "Business Flights Travel", website: "https://www.businessflights.travel" });
    try {
      expect(signed()).not.toContain("privacy-policy");
      expect(signed()).not.toMatch(/Fares vary by route|Don't want these updates|>Unsubscribe<|Terms of Use/); // and none of the marketing footer
      expect(quote()).toContain("https://www.businessflights.travel/privacy-policy");
    } finally {
      Object.assign(company, original);
    }
  });
});
