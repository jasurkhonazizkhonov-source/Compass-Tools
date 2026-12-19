import { describe, it, expect, vi, beforeEach } from "vitest";
import { htmlToPlainText } from "../design-system";
import { buildQuoteEmail } from "../templates";
import { toEmailSegments } from "../segment-mapper";
import type { ResolvedCompanyBranding } from "@/lib/company-config";

// Every customer message carries a plain-text part: derived from the HTML when the caller gave none. A text-only client, a screen-reader set-up and spam filters
// all rely on it. The conversion keeps the words and every real link, and drops styles, the hidden preview line, images (a tracking pixel has no text) and unsafe links.

const COMPANY: ResolvedCompanyBranding = {
  id: "c", name: "Test Travel Co", website: "https://test.example.com", phone: "+1 555 000 0000", brandColor: "#1c3a5e",
  logoEmailUrl: "https://test.example.com/logo-email.png", logoWebUrl: "https://test.example.com/logo-web.png", logoIconUrl: "https://test.example.com/logo-icon.png",
  signatureTemplate: "Best regards,\n{{first_name}} {{last_name}}\n{{phone_number}}",
};
type Raw = Parameters<typeof toEmailSegments>[0][number];
const raw = (id: string, flightNumber: string, from: [string, string], to: [string, string], dep: string, arr: string): Raw => ({
  id, flightNumber, bookingClass: "Y", cabin: "ECONOMY", departureAt: new Date(dep), arrivalAt: new Date(arr), durationMinutes: 480, airlineCodeRaw: "BA", connectionType: null,
  airline: { name: "British Airways", iata: "BA", icao: "BAW", logoUrl: null }, aircraftType: null, aircraftRaw: null, operatingCarrierName: null,
  departureAirport: { iata: from[0], city: from[1] }, arrivalAirport: { iata: to[0], city: to[1] }, isExtraLeg: false,
});
const PRICING = { adults: 1, children: 0, infants: 0, adultPrice: 500, childPrice: 0, infantPrice: 0, taxes: 40, serviceFee: 10, gratuity: 0, total: 550 };

describe("htmlToPlainText", () => {
  it("turns the real customer quote e-mail into readable text that still carries the itinerary, the price and the View Deal link", () => {
    const { html } = buildQuoteEmail({
      customerFirstName: "Casey", customerLastName: "Traveler", agentFullName: "David Chen", agent: { fullName: "David Chen", email: "david@example.test", phone: "+1 555 111 2222" },
      tripType: "ONE_WAY", passengerCount: 1, segments: toEmailSegments([raw("s1", "100", ["LHR", "London"], ["JFK", "New York"], "2027-05-01T10:00:00Z", "2027-05-01T18:00:00Z")]), pricing: PRICING,
      viewDealUrl: "https://businessflights.travel/quote/tok123", trackingPixelUrl: "https://businessflights.travel/api/track/quote-open/tok123", company: COMPANY,
    });
    const text = htmlToPlainText(html);
    expect(text).toContain("Casey");
    expect(text).toMatch(/London.*New York/);
    expect(text).toContain("LHR");
    expect(text).toContain("JFK");
    expect(text).toContain("View Deal (https://businessflights.travel/quote/tok123)");
    expect(text).toMatch(/\$550\.00/);
    expect(text).toContain("David Chen");
    expect(text).toContain("david@example.test");
    // nothing technical leaks into the text part
    expect(text).not.toMatch(/[<>]/);
    expect(text).not.toContain("quote-open"); // the tracking pixel is an image with no text
    expect(text).not.toMatch(/font-size|display\s*:|style=|role="presentation"/i);
    expect(text).not.toMatch(/\n{3,}/);
  });

  it("drops styles, scripts, the hidden inbox preview line and comments, and decodes entities", () => {
    const html = `<!--c--><html><head><style>.x{color:red}</style><title>t</title></head><body><div style="display:none;max-height:0">PREVIEW ONLY</div><script>alert(1)</script><p>Tom &amp; Jerry&nbsp;&middot; caf&eacute; &#8594; &#x2708;</p></body></html>`;
    const text = htmlToPlainText(html);
    expect(text).toBe("Tom & Jerry · caf&eacute; → ✈\n");
    expect(text).not.toMatch(/PREVIEW|alert|color:red/);
  });

  it("writes links as 'label (address)', mailto and tel as the plain address or label, and drops unsafe or empty links", () => {
    const text = htmlToPlainText(
      `<p><a href="https://x.example/a">Open</a> <a href="https://x.example/b">https://x.example/b</a> <a href="mailto:a@b.test">a@b.test</a> <a href="tel:+15550001111">Call us</a> <a href="javascript:alert(1)">Evil</a> <a href="data:text/html;base64,AAAA">Data</a> <a href="https://x.example/img"><img src="https://x.example/i.png"></a></p>`
    );
    expect(text).toContain("Open (https://x.example/a)");
    expect(text).toContain("https://x.example/b");
    expect(text).not.toContain("https://x.example/b (https://x.example/b)");
    expect(text).toContain("a@b.test");
    expect(text).toContain("Call us");
    expect(text).toContain("Evil");
    expect(text).not.toMatch(/javascript:|data:text/);
    expect(text).toContain("https://x.example/img"); // an image-only link still gives the address
  });

  it("keeps table rows on their own lines and list items as dashes, and never throws on malformed or empty input", () => {
    expect(htmlToPlainText("<table><tr><td>Adults</td><td>$500</td></tr><tr><td>Total</td><td>$550</td></tr></table>")).toBe("Adults $500\nTotal $550\n");
    expect(htmlToPlainText("<ul><li>One</li><li>Two</li></ul>")).toBe("- One\n- Two\n");
    for (const bad of ["", "<", "<p", "<a href=\"x", "&", "&#99999999999;", "<<>>", "\u0000"]) expect(() => htmlToPlainText(bad)).not.toThrow();
    expect(htmlToPlainText("")).toBe("\n");
  });
});

// The real send path: the raw message handed to the Gmail API now has BOTH parts, the caller's own text winning when given.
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

describe("the sent message has a text part", () => {
  beforeEach(() => {
    connections.clear();
    connections.set("acct-1", { accountId: "acct-1", googleEmail: "agent@example.test", scopes: ["https://www.googleapis.com/auth/gmail.send"], encryptedRefreshToken: "ENC:r", status: "CONNECTED" });
    getAccessToken.mockResolvedValue({ token: "t" });
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: "m1" }) });
  });
  const sentMime = () => Buffer.from(JSON.parse(fetchMock.mock.calls[0][1].body).raw, "base64url").toString("utf8");

  it("derives text/plain from the HTML when none was given", async () => {
    const { sendViaGmail } = await import("../gmail-send");
    await sendViaGmail({ accountId: "acct-1", to: "c@example.test", subject: "Your quote", html: `<p>Hello <a href="https://businessflights.travel/quote/tok">View Deal</a></p><img src="https://x.example/p.gif" width="1" height="1">` });
    const mime = sentMime();
    expect(mime).toMatch(/multipart\/alternative/);
    expect(mime).toMatch(/Content-Type: text\/plain/);
    expect(mime).toMatch(/Content-Type: text\/html/);
    expect(mime).toContain("View Deal (https://businessflights.travel/quote/tok)");
  });

  it("uses the caller's own text unchanged when one is supplied", async () => {
    const { sendViaGmail } = await import("../gmail-send");
    await sendViaGmail({ accountId: "acct-1", to: "c@example.test", subject: "s", html: "<p>html body</p>", text: "the caller's own text part" });
    const mime = sentMime();
    expect(mime).toContain("the caller's own text part");
    expect(mime).not.toContain("html body\r\n\r\n--"); // the derived text was not added on top
  });
});
