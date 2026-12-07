// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE proof of what is kept about WHERE a submission came from: for the company website's flight requests and contact form, city, region, country and
// time zone (as its privacy wording says) but no postal code, coordinates or accuracy radius; the CRM's own inquiry page keeps the finer detail.
// The geolocation database is a stand-in that knows everything about the address. Everything is invented; nothing is e-mailed.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/actions/lead-queue", () => ({ distributeNewWebsiteLead: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/server/geo/ip-geolocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/geo/ip-geolocation")>()),
  lookupIpLocation: vi.fn(async () => ({ status: "resolved", source: "stand-in database", location: { city: "Springfield", region: "Illinois", regionCode: "IL", country: "United States", countryCode: "US", timeZone: "America/Chicago", postalCode: "62704", latitude: 39.78, longitude: -89.65, accuracyRadiusKm: 10 } })),
}));

const TAG = `x01-${Date.now()}`;
const KEY = "k".repeat(16) + randomBytes(16).toString("hex");
const SECRET = "test-ingest-secret-0123456789-abcdefghij";
const IP = "203.0.113.77";

describe.skipIf(!enabled)("location detail kept for website submissions - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let sign: typeof import("@/server/website-request-signature").signWebsiteRequestV2;
  let n = 0;
  const leadIds: string[] = [];
  const emails: string[] = [];

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ signWebsiteRequestV2: sign } = await import("@/server/website-request-signature"));
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
  });
  beforeEach(async () => {
    vi.stubEnv("WEBSITE_API_KEY", KEY);
    vi.stubEnv("LEAD_INGEST_SECRET", SECRET);
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    await prisma.rateLimitCounter.deleteMany({ where: { OR: [{ key: { startsWith: "acct:website-api|" } }, { key: { contains: "203.0.113." } }] } });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (!enabled) return;
    await prisma.contactInquiry.deleteMany({ where: { email: { in: emails } } });
    await prisma.activity.deleteMany({ where: { leadId: { in: leadIds } } });
    await prisma.lead.deleteMany({ where: { id: { in: leadIds } } });
    await prisma.contact.deleteMany({ where: { primaryEmail: { in: emails } } });
    await prisma.$disconnect();
  });

  const headers = (path: string, body: string) => {
    const { context, signature } = sign({ secret: SECRET, method: "POST", path, companyId: "default-company", body, payload: { v: 2, ts: Math.floor(Date.now() / 1000), nonce: randomBytes(16).toString("base64url"), ip: IP, country: "US" } });
    return { "content-type": "application/json", "x-ct-visitor-context": context, "x-ct-visitor-signature": signature };
  };
  const email = () => {
    const e = `x01-${++n}-${TAG}@example.test`;
    emails.push(e);
    return e;
  };
  const kept = { city: "Springfield", country: "United States", countryCode: "US", timeZone: "America/Chicago", ipAddress: IP, geoStatus: "resolved" };
  const absent = { postalCode: null, latitude: null, longitude: null, accuracyRadiusKm: null };

  it("a website flight request keeps the town and country, no postal code or position", async () => {
    const { POST } = await import("@/app/api/v1/website/flight-inquiries/route");
    const path = "/api/v1/website/flight-inquiries";
    const body = JSON.stringify({ firstName: "Lee", lastName: TAG, phone: "+14155558801", email: email(), tripType: "ONE_WAY", departureAirportIata: "FRA", arrivalAirportIata: "MSP", departureDate: "2027-03-01" });
    const res = await POST(new Request(`http://compass-crm:3000${path}`, { method: "POST", headers: { ...headers(path, body), authorization: `Bearer ${KEY}`, "idempotency-key": `${TAG}-flight-1` }, body }));
    expect(res.status).toBe(201);
    const { leadId } = (await res.json()) as { leadId: string };
    leadIds.push(leadId);
    expect(await prisma.leadSubmissionInfo.findUniqueOrThrow({ where: { leadId } })).toMatchObject({ ...kept, ...absent });
  });

  it("the website's contact form keeps the town and country, no postal code or position; the CRM's own inquiry page keeps them", async () => {
    const contact = await import("@/app/api/public/contact-inquiry/route");
    const path = "/api/public/contact-inquiry";
    const body = JSON.stringify({ companyId: "default-company", firstName: "Lee", lastName: TAG, email: email(), phone: "+14155558802", subject: "GENERAL_INQUIRY", message: "hello" });
    const res = await contact.POST(new Request(`http://compass-crm:3000${path}`, { method: "POST", headers: headers(path, body), body }));
    expect(res.status).toBeLessThan(300);
    const website = await prisma.contactInquiry.findFirstOrThrow({ where: { email: emails.at(-1) }, include: { submissionInfo: true } });
    expect(website.source).toBe("BUSINESS_FLIGHTS_WEBSITE");
    expect(website.submissionInfo).toMatchObject({ ...kept, ...absent });

    const own = await import("@/app/api/public/crm-inquiry/route");
    const mine = JSON.stringify({ companyId: "default-company", firstName: "Lee", lastName: TAG, email: email(), phone: "+14155558803", subject: "GENERAL_INQUIRY", message: "hello" });
    const direct = await own.POST(new Request("http://crm.example.test/api/public/crm-inquiry", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.78" }, body: mine }));
    expect(direct.status).toBeLessThan(300);
    const crm = await prisma.contactInquiry.findFirstOrThrow({ where: { email: emails.at(-1) }, include: { submissionInfo: true } });
    expect(crm.source).toBe("CRM_WEBSITE");
    expect(crm.submissionInfo).toMatchObject({ city: "Springfield", postalCode: "62704", latitude: 39.78, longitude: -89.65, accuracyRadiusKm: 10 });
  });
});
