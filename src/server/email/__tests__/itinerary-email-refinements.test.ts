import { describe, it, expect } from "vitest";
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
  // The approved screenshot shows the white header logo at 161x68 and the (smaller) signature logo at 110x46, both with the company logo's proportions (object-fit:contain, never stretched).
  it("is 161x68 in the header and 110x46 in the signature of every customer e-mail that carries an itinerary", () => {
    for (const html of [quote(), confirmation()]) {
      expect(html).toContain('width="161" height="68"');
      expect(html).toContain('width="110" height="46"'); // signature
      expect(html.match(/object-fit:contain/g)?.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps the staff notification's own small logo placement (it keeps the internal page)", () => {
    expect(signed()).toContain('width="98" height="41"');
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
