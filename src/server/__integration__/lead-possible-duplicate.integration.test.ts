// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { createHash, randomBytes } from "node:crypto";

// REAL-DATABASE proof of possible-duplicate detection for website flight requests (docs/WEBSITE_LEAD_API.md, "Possible duplicates"): which requests are marked and which are not,
// the 30-minute window measured from the ORIGINAL, concurrency, the queue, a customer's later change, and the API's answers. Runs only when INTEGRATION_DATABASE_URL points at a
// DISPOSABLE PostgreSQL with this repo's migrations applied. Every scenario has its own company, so scenarios cannot see each other's leads, contacts or agents.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.CARD_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
  process.env.LEAD_IDENTITY_KEY = randomBytes(32).toString("base64");
}

type FakeAccount = { id: string; fullName: string; companyId: string; role: string };
let currentAccount: FakeAccount | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentAccount) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Never send a real e-mail: the "New Flight Request" mail an accepting agent gets is not what is tested here.
vi.mock("@/server/lead-assignment-email", () => ({ sendNewFlightRequestEmail: vi.fn(async () => ({ ok: true })) }));

const TAG = `dup-${Date.now()}`;
const KEY = "k".repeat(16) + randomBytes(16).toString("hex");
const INGEST_SECRET = "test-ingest-secret-0123456789-abcdefghij";
const MIN = 60_000;
let seq = 0;

describe.skipIf(!enabled)("possible duplicate flight requests — real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let intake: typeof import("@/server/lead-intake");
  let queue: typeof import("@/server/actions/lead-queue");
  let update: typeof import("@/server/website-lead-update");
  let POST: (req: Request) => Promise<Response>;
  const companyIds: string[] = [];

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    intake = await import("@/server/lead-intake");
    queue = await import("@/server/actions/lead-queue");
    update = await import("@/server/website-lead-update");
    ({ POST } = await import("@/app/api/v1/website/flight-inquiries/route"));
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv("WEBSITE_API_KEY", KEY);
    vi.stubEnv("WEBSITE_API_KEY_NEXT", "");
    vi.stubEnv("WEBSITE_API_ALLOW_PUBLIC_ROUTE", "");
    vi.stubEnv("LEAD_INGEST_SECRET", INGEST_SECRET);
    currentAccount = null;
  });
  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    if (!enabled) return;
    for (const companyId of companyIds) {
      await prisma.auditLog.deleteMany({ where: { entityType: "Lead", metadata: { path: ["companyId"], equals: companyId } } }).catch(() => undefined);
      await prisma.contact.deleteMany({ where: { companyId } }); // cascades leads, activities, segments
      await prisma.account.deleteMany({ where: { companyId } });
      await prisma.company.delete({ where: { id: companyId } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  });

  /** A company of its own, with `workers` agents waiting in the lead queue. */
  async function scenario(workers = 0) {
    const n = ++seq;
    const companyId = `${TAG}-co-${n}`;
    companyIds.push(companyId);
    await prisma.company.create({ data: { id: companyId, name: `Co ${n}`, signatureTemplate: "x" } });
    const agents: FakeAccount[] = [];
    for (let i = 0; i < workers; i++) {
      const a = await prisma.account.create({ data: { fullName: `Agent ${n}-${i}`, email: `agent-${n}-${i}-${TAG}@example.test`, role: "TRAVEL_AGENT", companyId } });
      await prisma.leadQueueEntry.create({ data: { accountId: a.id, isActive: true, joinedAt: new Date(Date.now() - (100 - i) * 1000) } });
      agents.push({ id: a.id, fullName: a.fullName, companyId, role: "TRAVEL_AGENT" });
    }
    const n2 = ++seq;
    // The request that every test starts from: unique customer, round trip, two adults.
    const request: Record<string, unknown> = {
      firstName: "Jane",
      lastName: `Doe${n2}`,
      phone: `+1415555${String(1000 + (n2 % 9000))}`,
      email: `jane${n2}-${TAG}@example.test`,
      tripType: "ROUND_TRIP",
      departureAirportIata: "FRA",
      arrivalAirportIata: "MSP",
      departureDate: "2027-03-01",
      returnDate: "2027-03-15",
      cabinClass: "BUSINESS",
      adults: 2,
      children: 0,
      infants: 0,
    };
    return { companyId, agents, request };
  }

  const newKey = () => `${TAG}-${++seq}-${randomBytes(4).toString("hex")}`;

  /** Saves one request through the very function both website entry points use. */
  async function submit(companyId: string, request: Record<string, unknown>, over: Record<string, unknown> = {}, key: string | null = newKey()) {
    const data = intake.flightInquiryBase.parse({ ...request, ...over, ...(key ? { submissionId: key } : {}) });
    return intake.createWebsiteFlightLead({ data, companyId, submissionInfo: undefined });
  }
  const created = (r: Awaited<ReturnType<typeof submit>>) => {
    if (r.status !== "created") throw new Error(`expected a created lead, got ${r.status}`);
    return r;
  };
  const lead = (id: string) => prisma.lead.findUniqueOrThrow({ where: { id } });
  const backdate = (id: string, ms: number) => prisma.lead.update({ where: { id }, data: { createdAt: new Date(Date.now() - ms) } });

  // ── what is marked ───────────────────────────────────────────────────────────────────────────────

  it("a request that repeats the identity under a new key is saved as its own lead, linked to the original, and the original is not touched", async () => {
    const { companyId, request } = await scenario();
    const first = created(await submit(companyId, request, { additionalNotes: "first" }));
    const originalBefore = await lead(first.id);
    const second = created(await submit(companyId, request, { additionalNotes: "second" }));

    expect(second.id).not.toBe(first.id);
    expect(second.possibleDuplicateOfId).toBe(first.id);
    expect(first.possibleDuplicateOfId).toBeUndefined();
    const dup = await lead(second.id);
    expect(dup.possibleDuplicateOfId).toBe(first.id);
    expect(dup.notes).toBe("second");
    expect(dup.coreRequestHash).toBe(originalBefore.coreRequestHash);
    expect(await lead(first.id)).toEqual(originalBefore); // nothing on the original changed (the activity rows are separate records)
  });

  it.each([
    ["notes", { additionalNotes: "Please call after 5" }],
    ["the budget", { approximateBudget: 4200, budgetCurrency: "EUR" }],
    ["the preferred airline", { preferredAirline: "Lufthansa" }],
    ["date flexibility", { datesFlexible: true, dateFlexibilityDays: 2 }],
    ["all four at once", { additionalNotes: "x", approximateBudget: 100, preferredAirline: "KLM", dateFlexibilityDays: 3 }],
  ])("a new key with a different %s is still a possible duplicate", async (_label, change) => {
    const { companyId, request } = await scenario();
    const first = created(await submit(companyId, request));
    const second = created(await submit(companyId, request, change));
    expect(second.possibleDuplicateOfId).toBe(first.id);
  });

  it.each([
    ["departure airport", { departureAirportIata: "ORD" }],
    ["arrival airport", { arrivalAirportIata: "LHR" }],
    ["departure date", { departureDate: "2027-03-02" }],
    ["return date", { returnDate: "2027-03-16" }],
    ["trip type", { tripType: "ONE_WAY" }],
    ["cabin", { cabinClass: "FIRST" }],
    ["number of adults", { adults: 3 }],
    ["number of children", { children: 1 }],
    ["number of infants", { infants: 1 }],
    ["first name", { firstName: "Janet" }],
    ["last name", { lastName: "Roe" }],
    ["e-mail", { email: "someone.else@example.test" }],
    ["phone", { phone: "+14155550199" }],
  ])("a different %s is a different request: not marked", async (_label, change) => {
    const { companyId, request } = await scenario();
    created(await submit(companyId, request));
    const other = created(await submit(companyId, request, change));
    expect(other.possibleDuplicateOfId).toBeUndefined();
    expect((await lead(other.id)).possibleDuplicateOfId).toBeNull();
  });

  it("a changed LATER leg of a multi-city trip is a different request; an identical multi-city request is a duplicate", async () => {
    const { companyId, request } = await scenario();
    const legs = [
      { departureAirportIata: "JFK", arrivalAirportIata: "LHR", departureDate: "2027-05-01" },
      { departureAirportIata: "LHR", arrivalAirportIata: "DXB", departureDate: "2027-05-08" },
      { departureAirportIata: "DXB", arrivalAirportIata: "JFK", departureDate: "2027-05-20" },
    ];
    const multi = { tripType: "MULTI_CITY", segments: legs, departureAirportIata: undefined, arrivalAirportIata: undefined, departureDate: undefined, returnDate: undefined };
    const first = created(await submit(companyId, request, multi));
    expect(created(await submit(companyId, request, { ...multi, additionalNotes: "again" })).possibleDuplicateOfId).toBe(first.id);
    expect(created(await submit(companyId, request, { ...multi, segments: [legs[0], legs[1], { ...legs[2], arrivalAirportIata: "EWR" }] })).possibleDuplicateOfId).toBeUndefined();
    expect(created(await submit(companyId, request, { ...multi, segments: [legs[0], legs[1], { ...legs[2], departureDate: "2027-05-21" }] })).possibleDuplicateOfId).toBeUndefined();
  });

  it("names and e-mail are compared after normalisation, but what was submitted is stored as it came", async () => {
    const { companyId, request } = await scenario();
    const first = created(await submit(companyId, request));
    const second = created(await submit(companyId, request, { firstName: "  JANE ", lastName: String(request.lastName).toUpperCase(), email: `  ${String(request.email).toUpperCase()} ` }));
    expect(second.possibleDuplicateOfId).toBe(first.id);
    const contact = await prisma.contact.findFirstOrThrow({ where: { companyId } });
    expect(contact.firstName).toBe("Jane"); // the contact keeps the first spelling; the lead did not rewrite it
  });

  it("two spellings of one phone number are the same; accents are kept, so Jos\u00e9 and Jose are different people", async () => {
    const { companyId, request } = await scenario();
    const first = created(await submit(companyId, request));
    expect(created(await submit(companyId, request, { phone: "+1 (415) 555-" + String(request.phone).slice(-4) })).possibleDuplicateOfId).toBe(first.id);

    const accent = await scenario();
    const jose = created(await submit(accent.companyId, accent.request, { firstName: "Jos\u00e9" }));
    expect(created(await submit(accent.companyId, accent.request, { firstName: "JOS\u00c9" })).possibleDuplicateOfId).toBe(jose.id);
    expect(created(await submit(accent.companyId, accent.request, { firstName: "Jose" })).possibleDuplicateOfId).toBeUndefined();
  });

  it("two different UNKNOWN airport codes never collide (the code that was sent is compared, not the airport it resolved to)", async () => {
    const { companyId, request } = await scenario();
    created(await submit(companyId, request, { arrivalAirportIata: "QQX" }));
    expect(created(await submit(companyId, request, { arrivalAirportIata: "QQY" })).possibleDuplicateOfId).toBeUndefined();
  });

  it("a missing optional e-mail is treated consistently: none and none repeat, none and one do not", async () => {
    const { companyId, request } = await scenario();
    const noEmail = { ...request, email: undefined };
    const first = created(await submit(companyId, noEmail));
    expect(created(await submit(companyId, noEmail)).possibleDuplicateOfId).toBe(first.id);
    expect(created(await submit(companyId, request)).possibleDuplicateOfId).toBeUndefined();
  });

  it("another company's identical request is its own original", async () => {
    const a = await scenario();
    const b = await scenario();
    created(await submit(a.companyId, a.request));
    expect(created(await submit(b.companyId, a.request)).possibleDuplicateOfId).toBeUndefined();
  });

  it("the same customer's contact is reused (no second contact), and the activities are on both leads", async () => {
    const { companyId, request } = await scenario();
    const first = created(await submit(companyId, request));
    const second = created(await submit(companyId, request));
    expect(await prisma.contact.count({ where: { companyId } })).toBe(1);
    const mark = (id: string) => prisma.activity.count({ where: { leadId: id, type: "LEAD_POSSIBLE_DUPLICATE" } });
    expect(await mark(first.id)).toBe(1);
    expect(await mark(second.id)).toBe(1);
    expect(await prisma.activity.count({ where: { leadId: second.id, type: "LEAD_CREATED" } })).toBe(1);
    // the activity text carries no personal data
    const texts = (await prisma.activity.findMany({ where: { type: "LEAD_POSSIBLE_DUPLICATE", leadId: { in: [first.id, second.id] } } })).map((a) => a.description).join(" ");
    expect(texts).not.toMatch(/jane|doe|@|\+1|FRA|MSP/i);
  });

  it("a different name with the same phone is a separate, unmarked lead on the SAME contact (contact matching is unchanged)", async () => {
    const { companyId, request } = await scenario();
    const first = created(await submit(companyId, request));
    const other = created(await submit(companyId, request, { firstName: "Janet", email: undefined }));
    expect(other.possibleDuplicateOfId).toBeUndefined();
    expect((await lead(other.id)).contactId).toBe((await lead(first.id)).contactId);
  });

  // ── the 30-minute window ─────────────────────────────────────────────────────────────────────────

  it("29:59 after the original is a duplicate; 30:01 is a new original", async () => {
    const inside = await scenario();
    const o1 = created(await submit(inside.companyId, inside.request));
    await backdate(o1.id, 29 * MIN + 59_000);
    expect(created(await submit(inside.companyId, inside.request)).possibleDuplicateOfId).toBe(o1.id);

    const outside = await scenario();
    const o2 = created(await submit(outside.companyId, outside.request));
    await backdate(o2.id, 30 * MIN + 1_000);
    const next = created(await submit(outside.companyId, outside.request));
    expect(next.possibleDuplicateOfId).toBeUndefined();
    expect((await lead(next.id)).coreRequestHash).toBeTruthy(); // and it starts a window of its own
  });

  it("a duplicate at minute 20 does not extend the window; one at minute 29 is marked against the ORIGINAL", async () => {
    const { companyId, request } = await scenario();
    const original = created(await submit(companyId, request));
    const early = created(await submit(companyId, request));
    expect(early.possibleDuplicateOfId).toBe(original.id);
    // it is now minute 29 (original) / minute 20 (the marked one) ...
    await backdate(original.id, 29 * MIN);
    await backdate(early.id, 20 * MIN);
    const late = created(await submit(companyId, request));
    expect(late.possibleDuplicateOfId).toBe(original.id); // ... and the later one is attached to the original, never to the marked lead
    // minute 40 for the original, minute 20 for the marked one: the window ended at 30, the marked lead does not keep it open
    await backdate(original.id, 40 * MIN);
    await backdate(early.id, 20 * MIN);
    await backdate(late.id, 11 * MIN);
    const fresh = created(await submit(companyId, request));
    expect(fresh.possibleDuplicateOfId).toBeUndefined();
  });

  // ── the same key ─────────────────────────────────────────────────────────────────────────────────

  it("the same key again returns the same lead and writes nothing; it is never 'a duplicate of itself'", async () => {
    const { companyId, request } = await scenario();
    const key = newKey();
    const first = created(await submit(companyId, request, {}, key));
    const again = await submit(companyId, request, { additionalNotes: "changed" }, key);
    expect(again).toEqual({ status: "duplicate", id: first.id });
    expect(await prisma.lead.count({ where: { contact: { companyId } } })).toBe(1);
  });

  it("the same key as a marked duplicate returns that duplicate (not a new lead, not the original)", async () => {
    const { companyId, request } = await scenario();
    created(await submit(companyId, request));
    const key = newKey();
    const marked = created(await submit(companyId, request, {}, key));
    expect(marked.possibleDuplicateOfId).toBeTruthy();
    expect(await submit(companyId, request, {}, key)).toEqual({ status: "duplicate", id: marked.id });
    expect(await prisma.lead.count({ where: { contact: { companyId } } })).toBe(2);
  });

  // ── concurrency ──────────────────────────────────────────────────────────────────────────────────

  it("ten simultaneous requests with ten different keys and one identity: one original, nine marked, one contact, consistent activities", async () => {
    const { companyId, request } = await scenario();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => submit(companyId, request, { additionalNotes: `copy ${i}` })));
    expect(results.every((r) => r.status === "created")).toBe(true);
    const leads = await prisma.lead.findMany({ where: { contact: { companyId } } });
    expect(leads).toHaveLength(10);
    const originals = leads.filter((l) => l.possibleDuplicateOfId === null);
    expect(originals).toHaveLength(1);
    expect(leads.filter((l) => l.possibleDuplicateOfId === originals[0].id)).toHaveLength(9);
    expect(await prisma.contact.count({ where: { companyId } })).toBe(1);
    expect(await prisma.activity.count({ where: { leadId: originals[0].id, type: "LEAD_POSSIBLE_DUPLICATE" } })).toBe(9);
    for (const l of leads.filter((x) => x.id !== originals[0].id)) {
      expect(await prisma.activity.count({ where: { leadId: l.id, type: "LEAD_POSSIBLE_DUPLICATE" } })).toBe(1);
      expect(await prisma.activity.count({ where: { leadId: l.id, type: "LEAD_CREATED" } })).toBe(1);
    }
  }, 60_000);

  it("six simultaneous requests with the SAME key save one lead", async () => {
    const { companyId, request } = await scenario();
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 6 }, () => submit(companyId, request, {}, key)));
    expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    expect(results.filter((r) => r.status === "duplicate")).toHaveLength(5);
    expect(await prisma.lead.count({ where: { contact: { companyId } } })).toBe(1);
  }, 60_000);

  it("simultaneous requests for DIFFERENT trips by the same phone number still create one contact and no marks", async () => {
    const { companyId, request } = await scenario();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => submit(companyId, request, { lastName: `Other${i}`, email: undefined })));
    expect(results.every((r) => r.status === "created" && !r.possibleDuplicateOfId)).toBe(true);
    expect(await prisma.contact.count({ where: { companyId } })).toBe(1);
    expect(await prisma.lead.count({ where: { contact: { companyId }, possibleDuplicateOfId: { not: null } } })).toBe(0);
  }, 60_000);

  // ── the queue ────────────────────────────────────────────────────────────────────────────────────

  it("a marked duplicate is never offered on its own; the sweep skips it; accepting the original gives it to the same agent", async () => {
    const { companyId, agents, request } = await scenario(1);
    const original = created(await submit(companyId, request));
    expect((await lead(original.id)).offeredToId).toBe(agents[0].id); // the original is offered as usual
    const dup = created(await submit(companyId, request));
    let row = await lead(dup.id);
    expect(row).toMatchObject({ possibleDuplicateOfId: original.id, assignedAgentId: null, offeredToId: null, queueDistributedAt: null });

    await queue.distributePendingWebsiteLeads();
    expect(await queue.distributeNewWebsiteLead(dup.id)).toMatchObject({ offered: false });
    expect((await lead(dup.id)).offeredToId).toBeNull();

    currentAccount = agents[0];
    expect((await queue.acceptLeadOffer(original.id)).ok).toBe(true);
    row = await lead(dup.id);
    expect(row).toMatchObject({ assignedAgentId: agents[0].id, status: "NEW", offeredToId: null });
    expect(await prisma.leadStatusHistory.count({ where: { leadId: dup.id, toStatus: "NEW" } })).toBe(1);
    expect(await prisma.notification.count({ where: { accountId: agents[0].id, type: "LEAD_ASSIGNED" } })).toBe(1); // one lead's worth of work, one notification
  });

  it("a duplicate of an original that is already assigned follows its agent and is not distributed", async () => {
    const { companyId, agents, request } = await scenario(1);
    const original = created(await submit(companyId, request));
    currentAccount = agents[0];
    await queue.acceptLeadOffer(original.id);
    const dup = created(await submit(companyId, request));
    expect(await lead(dup.id)).toMatchObject({ possibleDuplicateOfId: original.id, assignedAgentId: agents[0].id, status: "ACCEPTED", offeredToId: null });
  });

  it("with no agent available at all, the marked duplicate simply waits (nothing is offered, nothing is lost)", async () => {
    const { companyId, request } = await scenario(0);
    const original = created(await submit(companyId, request));
    const dup = created(await submit(companyId, request));
    expect(await lead(original.id)).toMatchObject({ assignedAgentId: null, offeredToId: null });
    expect(await lead(dup.id)).toMatchObject({ possibleDuplicateOfId: original.id, assignedAgentId: null, offeredToId: null });
  });

  // ── what the pages show ──────────────────────────────────────────────────────────────────────────

  it("the lead pages' links: an Administrator sees the original and the repeats; an agent who does not hold the leads sees that the lead is marked but gets no name and no link", async () => {
    const { companyId, agents, request } = await scenario(2);
    const original = created(await submit(companyId, request));
    const dup = created(await submit(companyId, request));
    const admin = await prisma.account.create({ data: { fullName: "Ada Admin", email: `admin-${TAG}-${++seq}@example.test`, role: "ADMIN", status: "ACTIVE", companyId } });
    const { getLeadDuplicateLinks, visibleOriginalIds } = await import("@/server/queries/lead-duplicates");
    const adminViewer = { id: admin.id, role: "ADMIN" as const, companyId };
    const outsider = { id: agents[1].id, role: "TRAVEL_AGENT" as const, companyId };

    const onDuplicate = await getLeadDuplicateLinks(dup.id, original.id, adminViewer);
    expect(onDuplicate.original?.id).toBe(original.id);
    expect(onDuplicate.originalNotVisible).toBe(false);
    const onOriginal = await getLeadDuplicateLinks(original.id, null, adminViewer);
    expect(onOriginal.repeats.map((r) => r.id)).toEqual([dup.id]);

    const hidden = await getLeadDuplicateLinks(dup.id, original.id, outsider);
    expect(hidden.original).toBeNull();
    expect(hidden.originalNotVisible).toBe(true);
    expect(hidden.repeats).toEqual([]);
    expect([...(await visibleOriginalIds([original.id], adminViewer))]).toEqual([original.id]);
    expect((await visibleOriginalIds([original.id], outsider)).size).toBe(0);
    expect((await visibleOriginalIds([], adminViewer)).size).toBe(0);
  });

  // ── a later change by the customer ───────────────────────────────────────────────────────────────

  async function versioned(companyId: string, request: Record<string, unknown>, over: Record<string, unknown> = {}) {
    const key = newKey();
    const body = { ...request, ...over };
    const data = intake.flightInquiryBase.omit({ submissionId: true }).parse(body);
    const bodySha256 = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const result = created(await intake.createWebsiteFlightLead({ data: { ...data, submissionId: key }, companyId, submissionInfo: undefined, firstVersion: { bodySha256, data } }));
    return { id: result.id, key, bodySha256, possibleDuplicateOfId: result.possibleDuplicateOfId };
  }
  async function change(companyId: string, v: { id: string; bodySha256: string }, request: Record<string, unknown>, over: Record<string, unknown>) {
    const data = intake.flightInquiryBase.omit({ submissionId: true }).parse({ ...request, ...over });
    return update.applyWebsiteLeadUpdate({ leadId: v.id, companyId, data, bodySha256: createHash("sha256").update(JSON.stringify({ ...request, ...over, rev: Math.random() })).digest("hex"), knownVersions: [v.bodySha256] });
  }

  it("a change that keeps the core identity (notes, budget) leaves a marked lead marked, and does not alter its fingerprint", async () => {
    const { companyId, request } = await scenario();
    const original = await versioned(companyId, request);
    const dup = await versioned(companyId, request);
    expect(dup.possibleDuplicateOfId).toBe(original.id);
    const before = await lead(dup.id);
    expect((await change(companyId, dup, request, { additionalNotes: "more" })).status).toBe("updated");
    const after = await lead(dup.id);
    expect(after.notes).toBe("more");
    expect(after.possibleDuplicateOfId).toBe(original.id);
    expect(after.coreRequestHash).toBe(before.coreRequestHash);
  });

  it("a change to a marked lead's identity unmarks it (it is no longer the same request), refreshes its fingerprint and sends it to the queue; the original is untouched", async () => {
    const { companyId, request } = await scenario(2); // one agent already holds the live offer for the original, so the other can be offered the unmarked lead
    const original = await versioned(companyId, request);
    const dup = await versioned(companyId, request);
    const originalBefore = await lead(original.id);
    const before = await lead(dup.id);
    expect((await change(companyId, dup, request, { arrivalAirportIata: "LHR" })).status).toBe("updated");
    const after = await lead(dup.id);
    expect(after.possibleDuplicateOfId).toBeNull();
    expect(after.coreRequestHash).not.toBe(before.coreRequestHash);
    expect(after.offeredToId).not.toBeNull(); // an independent lead now: offered like any other
    expect(after.offeredToId).not.toBe((await lead(original.id)).offeredToId);
    expect(await prisma.activity.count({ where: { leadId: dup.id, type: "LEAD_POSSIBLE_DUPLICATE", description: { startsWith: "No longer a possible duplicate" } } })).toBe(1);
    expect(await lead(original.id)).toEqual(originalBefore);
  });

  it("a change to an ORIGINAL's identity refreshes its fingerprint: the old identity starts a new original, the new identity matches it; existing marks stay", async () => {
    const { companyId, request } = await scenario();
    const original = await versioned(companyId, request);
    const dup = await versioned(companyId, request);
    expect((await change(companyId, original, request, { arrivalAirportIata: "LHR" })).status).toBe("updated");
    expect((await lead(dup.id)).possibleDuplicateOfId).toBe(original.id); // the relationship was true when it was made
    expect(created(await submit(companyId, request)).possibleDuplicateOfId).toBeUndefined(); // the old trip is a new original now
    expect(created(await submit(companyId, request, { arrivalAirportIata: "LHR" })).possibleDuplicateOfId).toBe(original.id);
  });

  it("a marked lead somebody has worked on is never changed: the customer's change is only a note, and the mark and fingerprint stay", async () => {
    const { companyId, agents, request } = await scenario(1);
    const original = await versioned(companyId, request);
    currentAccount = agents[0];
    await queue.acceptLeadOffer(original.id);
    const dup = await versioned(companyId, request);
    const before = await lead(dup.id);
    expect(before.assignedAgentId).toBe(agents[0].id);
    expect((await change(companyId, dup, request, { arrivalAirportIata: "LHR" })).status).toBe("noted");
    const after = await lead(dup.id);
    expect(after.possibleDuplicateOfId).toBe(original.id);
    expect(after.coreRequestHash).toBe(before.coreRequestHash);
    expect(after.arrivalAirportId).toBe(before.arrivalAirportId);
  });

  // ── the API ──────────────────────────────────────────────────────────────────────────────────────

  describe("POST /api/v1/website/flight-inquiries", () => {
    const call = (body: unknown, key: string) =>
      POST(new Request("http://compass-crm:3000/api/v1/website/flight-inquiries", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "idempotency-key": key }, body: JSON.stringify(body) }));
    const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
    const routeBody = (request: Record<string, unknown>, over: Record<string, unknown> = {}) => {
      const body: Record<string, unknown> = { ...request, ...over };
      for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
      return body;
    };

    it("a new key with the same identity is 201 duplicate:false with its OWN id and possibleDuplicate:true; the same key again is 200 duplicate:true; the same key with another body is 409", async () => {
      const { companyId, request } = await scenario();
      vi.stubEnv("WEBSITE_API_COMPANY_ID", companyId);
      const first = await call(routeBody(request), newKey());
      expect(first.status).toBe(201);
      const firstBody = await json(first);
      expect(firstBody).toEqual({ ok: true, leadId: expect.any(String), duplicate: false }); // an ordinary original: no extra field

      const key = newKey();
      const second = await call(routeBody(request, { additionalNotes: "again" }), key);
      expect(second.status).toBe(201);
      const secondBody = await json(second);
      expect(secondBody).toEqual({ ok: true, leadId: expect.any(String), duplicate: false, possibleDuplicate: true });
      expect(secondBody.leadId).not.toBe(firstBody.leadId);
      expect((await lead(secondBody.leadId as string)).possibleDuplicateOfId).toBe(firstBody.leadId);
      expect(await prisma.auditLog.count({ where: { entityId: secondBody.leadId as string, action: "WEBSITE_API_LEAD_POSSIBLE_DUPLICATE" } })).toBe(1);

      const repeat = await call(routeBody(request, { additionalNotes: "again" }), key);
      expect(repeat.status).toBe(200);
      expect(await json(repeat)).toEqual({ ok: true, leadId: secondBody.leadId, duplicate: true });

      const clash = await call(routeBody(request, { additionalNotes: "a third text" }), key);
      expect(clash.status).toBe(409);
      expect(((await json(clash)).error as { code: string }).code).toBe("idempotency_key_reused");
      expect(await prisma.lead.count({ where: { contact: { companyId } } })).toBe(2);
    });

    it("a new key with a different identity is an ordinary original", async () => {
      const { companyId, request } = await scenario();
      vi.stubEnv("WEBSITE_API_COMPANY_ID", companyId);
      await call(routeBody(request), newKey());
      const other = await call(routeBody(request, { departureDate: "2027-04-01" }), newKey());
      expect(other.status).toBe(201);
      expect(await json(other)).toEqual({ ok: true, leadId: expect.any(String), duplicate: false });
    });
  });
});
