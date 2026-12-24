import { describe, it, expect } from "vitest";
import { buildMarketingCampaignEmail, buildSequenceEmail } from "../templates";
import { htmlToPlainText } from "../design-system";
import type { ResolvedCompanyBranding } from "@/lib/company-config";

// 24 Dec 2026 - the footer every MARKETING e-mail (an automated sequence step, a newsletter campaign) ends with. The owner's wording, verbatim: the company only (never a person), the
// address, website and phone, links to the Privacy Policy and Terms of Use, why it was sent with a working unsubscribe link, and the fares disclaimer.

const BFT: ResolvedCompanyBranding = {
  id: "bft",
  name: "Business Flights Travel",
  website: "https://www.businessflights.travel",
  phone: "+1 (415) 570-9267",
  brandColor: "#1c3a5e",
  logoEmailUrl: "https://www.businessflights.travel/logo.png",
  logoEmailOnDarkUrl: "https://www.businessflights.travel/logo-light.png",
  logoWebUrl: "https://www.businessflights.travel/logo.png",
  logoIconUrl: "https://www.businessflights.travel/icon.png",
  signatureTemplate: "Best regards,\n{{first_name}} {{last_name}}\n{{phone_number}}",
};
const OTHER: ResolvedCompanyBranding = {
  ...BFT,
  id: "other",
  name: "Other Air Travel",
  website: "https://other.example.test",
  phone: "+1 555 000 0000",
  logoEmailUrl: "https://other.example.test/logo.png",
  logoEmailOnDarkUrl: "https://other.example.test/logo-light.png",
  logoWebUrl: "https://other.example.test/logo.png",
  logoIconUrl: "https://other.example.test/icon.png",
};
const agent = { fullName: "Tom Anderson", email: "tom.anderson@example.test", phone: "+1 415 555 0123" };

const ENROLLMENT_URL = "https://compass-tools.com/api/public/sequence-unsubscribe?enrollment=cmenroll0123456789abcdef";
const SUBSCRIBER_URL = "https://compass-tools.com/api/public/unsubscribe?token=3f2b8c1e-aaaa-bbbb-cccc-1234567890ab";
const PRIVACY = "https://www.businessflights.travel/privacy-policy";
const TERMS = "https://www.businessflights.travel/terms-of-service";

const sequence = (company = BFT) => buildSequenceEmail({ subject: "Your Singapore trip", bodyText: "Hi Alexandra,\n\nHere are three things to check before you travel.", agent, company, unsubscribeUrl: ENROLLMENT_URL });
const campaign = (company = BFT) => buildMarketingCampaignEmail({ subject: "Spring fares are in", htmlContent: "<p>Business class to Asia from <strong>$2,400</strong>.</p>", unsubscribeUrl: SUBSCRIBER_URL, company });
const plain = (html: string) => htmlToPlainText(html);
const flat = (html: string) => plain(html).replace(/\s+/g, " ").trim();

describe("the marketing footer, as the owner specified it", () => {
  it("a sequence step ends with exactly these lines, in this order, with working links (plain text carries the full URLs)", () => {
    const t = flat(sequence().html);
    const lines = [
      "Business Flights Travel",
      "350 Sansome St, San Francisco, CA 94104, United States",
      `www.businessflights.travel (https://www.businessflights.travel) · +1 (415) 570-9267`,
      `Privacy Policy (${PRIVACY}) · Terms of Use (${TERMS})`,
      `You are receiving this message following your travel enquiry with Business Flights Travel. Don't want these updates? Unsubscribe (${ENROLLMENT_URL}).`,
      "Fares vary by route, travel dates, and availability.",
    ];
    let at = t.lastIndexOf("Business Flights Travel 350 Sansome");
    expect(at).toBeGreaterThan(0);
    for (const line of lines) {
      const found = t.indexOf(line, at);
      expect(found, line).toBeGreaterThanOrEqual(at);
      at = found + line.length;
    }
  });

  it("a campaign ends with the same footer; because its readers subscribed (they did not all make an enquiry) the reason says so", () => {
    const html = campaign().html;
    const t = flat(html);
    expect(t).toContain("350 Sansome St, San Francisco, CA 94104, United States");
    expect(t).toContain(`Privacy Policy (${PRIVACY}) · Terms of Use (${TERMS})`);
    expect(t).toContain(`You are receiving this message because you subscribed to updates from Business Flights Travel. Don't want these updates? Unsubscribe (${SUBSCRIBER_URL}).`);
    expect(t).not.toContain("following your travel enquiry");
    expect(t.endsWith("Fares vary by route, travel dates, and availability.")).toBe(true);
  });

  it.each([
    ["sequence step", () => sequence().html],
    ["campaign", () => campaign().html],
  ])("the %s has the three links in the HTML, once each, and the real unsubscribe address", (_name, build) => {
    const html = build();
    for (const href of [PRIVACY, TERMS, "https://www.businessflights.travel"]) expect(html.split(`href="${href}"`).length - 1, href).toBe(1);
    expect(html).toMatch(/>Privacy Policy<\/a>/);
    expect(html).toMatch(/>Terms of Use<\/a>/);
    expect(html).toMatch(/>Unsubscribe<\/a>\./);
    expect(html).toMatch(/href="https:\/\/compass-tools\.com\/api\/public\/(sequence-unsubscribe\?enrollment=cmenroll0123456789abcdef|unsubscribe\?token=3f2b8c1e-aaaa-bbbb-cccc-1234567890ab)"/);
    expect(html).not.toMatch(/enrollment=(preview|\{|%7B|ENROLLMENT|undefined)/i);
  });

  it.each([
    ["sequence step", () => sequence().html],
    ["campaign", () => campaign().html],
  ])("the %s has no personal sign-off, name, direct line or address", (_name, build) => {
    const html = build();
    const t = plain(html);
    for (const personal of ["Best regards,\nTom", "Tom Anderson", "tom.anderson@example.test", "+1 415 555 0123", "mailto:"]) expect(html + t, personal).not.toContain(personal);
    // the company line is the only name that signs the message
    expect(t).not.toMatch(/\bBest regards\b/i);
  });

  it("the footer is inside the navy company block, in plain table/inline-style markup (no flex, grid, float or positioning)", () => {
    for (const html of [sequence().html, campaign().html]) {
      const footer = html.slice(html.lastIndexOf("Business Flights Travel</p>") - 200);
      expect(footer).not.toMatch(/display:\s*(flex|grid)|float:|position:\s*(absolute|fixed|relative)/i);
    }
  });

  it("a company whose address and legal pages are not known gets no invented ones: its name, website, phone, the reason, the unsubscribe link and the fares line", () => {
    const html = sequence(OTHER).html;
    const t = flat(html);
    expect(t).toContain("Other Air Travel other.example.test (https://other.example.test) · +1 555 000 0000");
    expect(html).not.toContain("Sansome");
    expect(html).not.toContain("businessflights.travel");
    expect(t).not.toMatch(/Privacy Policy|Terms of Use/);
    expect(t).toContain(`following your travel enquiry with Other Air Travel. Don't want these updates? Unsubscribe (${ENROLLMENT_URL}).`);
    expect(t).toContain("Fares vary by route, travel dates, and availability.");
  });

  it("a one-to-one message (no unsubscribe URL) is NOT a marketing e-mail: the agent's signature stays, there is no unsubscribe line and no fares disclaimer", () => {
    const html = buildSequenceEmail({ subject: "Re: your question", bodyText: "Thanks for getting in touch.", agent, company: BFT }).html;
    expect(plain(html)).toContain("Tom Anderson");
    expect(html).not.toMatch(/Unsubscribe|Fares vary|following your travel enquiry/);
  });
});
