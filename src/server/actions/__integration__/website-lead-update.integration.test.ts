// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { createHash, randomBytes } from "node:crypto";

// REAL-DATABASE proof of PUT /api/v1/website/flight-inquiries/{key} (docs/WEBSITE_LEAD_API.md, "Changing a request"): the same key stays one lead; an untouched
// lead takes the customer's change; a worked lead is never overwritten; two changes cannot silently overwrite each other; signatures bind method, path and body.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Everything is invented; nothing is e-mailed.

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

const TAG = `wup-${Date.now()}`;
const KEY = "k".repeat(16) + randomBytes(16).toString("hex");
const SECRET = "test-ingest-secret-0123456789-abcdefghij";
const COMPANY = "default-company";
// New numbers on every run: rows left by an interrupted run must not look like "this phone belongs to another contact".
const PHONE_BLOCK = 2000 + (Date.now() % 7000);
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
let seq = 0;

describe.skipIf(!enabled)("changing a website request - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let POST: (req: Request) => Promise<Response>;
  let PUT: (req: Request, ctx: { params: Promise<{ key: string }> }) => Promise<Response>;
  let sign: typeof import("@/server/website-request-signature").signWebsiteRequestV2;
  let deriveId: typeof import("@/server/website-lead-id").deriveWebsiteLeadId;
  let agentId = "";
  let adminId = "";
  const leadIds = new Set<string>();
  const emails = new Set<string>();

  const request = (over: Record<string, unknown> = {}) => {
    const n = ++seq;
    const email = `u${n}-${TAG}@example.test`;
    emails.add(email);
    return { firstName: "Jane", lastName: `Change${n}`, phone: `+1415557${String(PHONE_BLOCK + n)}`, email, tripType: "ONE_WAY", departureAirportIata: "FRA", arrivalAirportIata: "MSP", departureDate: "2026-12-01", cabinClass: "BUSINESS", adults: 1, ...over };
  };
  const signed = (method: string, path: string, body: string, over: { secret?: string; company?: string; signedBody?: string; signedMethod?: string; signedPath?: string } = {}) => {
    const { context, signature } = sign({
      secret: over.secret ?? SECRET, method: over.signedMethod ?? method, path: over.signedPath ?? path, companyId: over.company ?? COMPANY, body: over.signedBody ?? body,
      payload: { v: 2, ts: Math.floor(Date.now() / 1000), nonce: randomBytes(16).toString("base64url") },
    });
    return { "x-ct-visitor-context": context, "x-ct-visitor-signature": signature };
  };
  const base = "http://compass-crm:3000";
  const PATH = "/api/v1/website/flight-inquiries";
  async function create(body: Record<string, unknown>, key = `${TAG}-${++seq}-${randomBytes(4).toString("hex")}`) {
    const text = JSON.stringify(body);
    const res = await POST(new Request(base + PATH, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "idempotency-key": key, ...signed("POST", PATH, text) }, body: text }));
    const j = (await res.json()) as { leadId?: string; duplicate?: boolean };
    if (j.leadId) leadIds.add(j.leadId);
    return { key, text, status: res.status, duplicate: j.duplicate, id: j.leadId! };
  }
  type PutOptions = { known?: string[] | null; auth?: string; headers?: Record<string, string>; sign?: Parameters<typeof signed>[3] | null; replay?: Record<string, string> };
  async function change(key: string, body: Record<string, unknown> | string, options: PutOptions = {}) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const path = `${PATH}/${key}`;
    const signature = options.replay ?? (options.sign === null ? {} : signed("PUT", path, text, options.sign ?? {}));
    const headers: Record<string, string> = { "content-type": "application/json", authorization: options.auth ?? `Bearer ${KEY}`, ...signature, ...(options.headers ?? {}) };
    if (options.known !== null) headers["if-match"] = (options.known ?? []).map((h) => `"${h}"`).join(", ");
    const res = await PUT(new Request(base + path, { method: "PUT", headers, body: text }), { params: Promise.resolve({ key }) });
    const json = (await res.json()) as { ok: boolean; outcome?: string; revision?: number; leadId?: string; error?: { code: string } };
    return { status: res.status, text, signature, ...json };
  }
  const lead = (id: string) => prisma.lead.findUniqueOrThrow({ where: { id }, include: { contact: { include: { emails: true, phones: true } }, segments: { orderBy: { sequence: "asc" } }, submissionRevisions: { orderBy: { revision: "asc" } }, arrivalAirport: true } });
  const notes = (id: string) => prisma.note.findMany({ where: { leadId: id }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ POST } = await import("@/app/api/v1/website/flight-inquiries/route"));
    ({ PUT } = await import("@/app/api/v1/website/flight-inquiries/[key]/route"));
    ({ signWebsiteRequestV2: sign } = await import("@/server/website-request-signature"));
    ({ deriveWebsiteLeadId: deriveId } = await import("@/server/website-lead-id"));
    await prisma.company.upsert({ where: { id: COMPANY }, update: {}, create: { id: COMPANY, name: "Test Co", signatureTemplate: "Regards" } });
    agentId = (await prisma.account.create({ data: { fullName: `Agent ${TAG}`, email: `agent-${TAG}@example.test`, role: "TRAVEL_AGENT", status: "ACTIVE", companyId: COMPANY } })).id;
    adminId = (await prisma.account.create({ data: { fullName: `Admin ${TAG}`, email: `admin-${TAG}@example.test`, role: "ADMIN", status: "ACTIVE", companyId: COMPANY } })).id;
  });
  beforeEach(async () => {
    vi.stubEnv("WEBSITE_API_KEY", KEY);
    vi.stubEnv("WEBSITE_API_KEY_NEXT", "");
    vi.stubEnv("WEBSITE_API_COMPANY_ID", "");
    vi.stubEnv("WEBSITE_API_ALLOW_PUBLIC_ROUTE", "");
    vi.stubEnv("LEAD_INGEST_SECRET", SECRET);
    vi.stubEnv("WEBSITE_SIGNATURE_REQUIRED", "true");
    await prisma.rateLimitCounter.deleteMany({ where: { OR: [{ key: { startsWith: "acct:website-api|" } }, { key: { contains: "WEBSITE_FLIGHT" } }] } });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (!enabled) return;
    const ids = [...leadIds];
    await prisma.notification.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.activity.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.note.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.quote.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.lead.deleteMany({ where: { id: { in: ids } } });
    const contacts = await prisma.contact.findMany({ where: { OR: [{ primaryEmail: { in: [...emails] } }, { lastName: { contains: TAG } }] }, select: { id: true } });
    await prisma.activity.deleteMany({ where: { contactId: { in: contacts.map((c) => c.id) } } });
    await prisma.contact.deleteMany({ where: { id: { in: contacts.map((c) => c.id) } } });
    await prisma.account.deleteMany({ where: { id: { in: [agentId, adminId] } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it("an untouched lead takes the change: same lead, new details and legs, own contact updated, version kept; a retry changes nothing", async () => {
    const original = request();
    const made = await create(original);
    const email = `new-${TAG}-${seq}@example.test`;
    emails.add(email);
    const next = { ...original, firstName: "Janet", email, tripType: "MULTI_CITY", departureAirportIata: "FRA", arrivalAirportIata: "MSP", segments: [{ departureAirportIata: "FRA", arrivalAirportIata: "MSP", departureDate: "2026-12-02" }, { departureAirportIata: "MSP", arrivalAirportIata: "LAX", departureDate: "2026-12-09" }], adults: 3, additionalNotes: "Two more people" };
    const first = await change(made.key, next, { known: [sha(made.text)] });
    expect(first).toMatchObject({ status: 200, ok: true, outcome: "updated", revision: 2, leadId: made.id });
    const after = await lead(made.id);
    expect(after).toMatchObject({ adults: 3, tripType: "MULTI_CITY", notes: "Two more people", status: "ATTEMPTING_TO_CONTACT" });
    expect(after.segments.map((s) => s.sequence)).toEqual([1, 2]);
    expect(after.contact).toMatchObject({ firstName: "Janet", primaryEmail: email });
    expect(after.contact.emails.map((e) => e.email)).toEqual([email]);
    expect(after.submissionRevisions.map((r) => [r.revision, r.outcome])).toEqual([[1, "created"], [2, "updated"]]);
    expect(await prisma.lead.count({ where: { contactId: after.contactId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: made.id, action: "WEBSITE_API_LEAD_UPDATED" } })).toBe(1);
    expect(await notes(made.id)).toHaveLength(0);

    const retry = await change(made.key, first.text, { known: [sha(made.text)] });
    expect(retry).toMatchObject({ status: 200, outcome: "unchanged", revision: 2 });
    expect((await lead(made.id)).submissionRevisions).toHaveLength(2);
    // A late retry of the very first send is still recognised as that submission and creates nothing.
    const again = await create(original, made.key);
    expect(again).toMatchObject({ status: 200, duplicate: true, id: made.id });
  });

  it("a change must name the current version: a stale one is refused and writes nothing; naming every version sent works", async () => {
    const original = request();
    const made = await create(original);
    const second = await change(made.key, { ...original, adults: 2 }, { known: [sha(made.text)] });
    expect(second.outcome).toBe("updated");
    const stale = await change(made.key, { ...original, adults: 5 }, { known: [sha(made.text)] });
    expect(stale).toMatchObject({ status: 409, error: { code: "version_conflict" } });
    expect((await lead(made.id)).adults).toBe(2);
    const informed = await change(made.key, { ...original, adults: 4 }, { known: [sha(made.text), sha(second.text)] });
    expect(informed).toMatchObject({ status: 200, outcome: "updated", revision: 3 });
    expect((await lead(made.id)).adults).toBe(4);
  });

  it("two different changes from the same base at the same moment: exactly one is applied", async () => {
    for (let round = 0; round < 5; round++) {
      const original = request();
      const made = await create(original);
      const results = await Promise.all([2, 6].map((adults) => change(made.key, { ...original, adults }, { known: [sha(made.text)] })));
      expect(results.map((r) => r.status).sort(), `round ${round}`).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200)!;
      const after = await lead(made.id);
      expect(after.adults).toBe(JSON.parse(winner.text).adults);
      expect(after.submissionRevisions).toHaveLength(2);
    }
  });

  const workedBy: Array<[string, (id: string, contactId: string) => Promise<unknown>]> = [
    ["an agent accepted it", (id) => prisma.lead.update({ where: { id }, data: { assignedAgentId: agentId, status: "NEW" } })],
    ["staff changed a travel detail", (id) => prisma.lead.update({ where: { id }, data: { cabinClass: "FIRST" } })],
    ["staff wrote a note", (id, contactId) => prisma.note.create({ data: { leadId: id, contactId, authorId: agentId, body: "called, no answer" } })],
    ["staff did something on it", (id, contactId) => prisma.activity.create({ data: { leadId: id, contactId, actorId: agentId, type: "LEAD_UPDATED", description: "Priority changed" } })],
    ["a quote exists", (id, contactId) => prisma.quote.create({ data: { quoteNumber: `Q-${TAG}-${++seq}`, secureToken: `tok-${TAG}-${seq}`, leadId: id, contactId, status: "DRAFT", adults: 1, adultPrice: 1, total: 1 } })],
    ["a task exists", (id, contactId) => prisma.task.create({ data: { title: "follow up", leadId: id, contactId, assigneeId: agentId } })],
  ];
  it.each(workedBy)("a worked lead (%s) is never overwritten: the change becomes a note and someone is told", async (_why, work) => {
    const original = request();
    const made = await create(original);
    const before = await lead(made.id);
    await work(made.id, before.contactId);
    const frozen = await lead(made.id);
    const result = await change(made.key, { ...original, firstName: "Mallory", adults: 7, arrivalAirportIata: "LAX" }, { known: [sha(made.text)] });
    expect(result).toMatchObject({ status: 200, outcome: "noted", revision: 2 });
    const after = await lead(made.id);
    for (const field of ["adults", "cabinClass", "arrivalAirportId", "departureAirportId", "status", "assignedAgentId", "notes"] as const) expect(after[field], field).toEqual(frozen[field]);
    expect(after.contact.firstName).toBe("Jane");
    const system = (await notes(made.id)).filter((n) => n.authorId === null);
    expect(system).toHaveLength(1);
    expect(system[0].body).toContain("adults: 1 -> 7");
    expect(system[0].body).toContain("arrivalAirportIata: MSP -> LAX");
    const told = await prisma.notification.findMany({ where: { leadId: made.id, type: "LEAD_CHANGED_BY_CUSTOMER" } });
    expect(told.length).toBeGreaterThan(0);
    if (after.assignedAgentId) expect(told.map((t) => t.accountId)).toEqual([after.assignedAgentId]);
    else expect(told.map((t) => t.accountId)).toContain(adminId);
    // The retry of that change tells nobody twice.
    expect((await change(made.key, result.text, { known: [sha(made.text)] })).outcome).toBe("unchanged");
    expect(await prisma.notification.count({ where: { leadId: made.id, type: "LEAD_CHANGED_BY_CUSTOMER" } })).toBe(told.length);
  });

  it("contact details are left alone when the contact existed before, or the new ones belong to someone else", async () => {
    const owner = request();
    await create(owner);
    const second = request({ email: owner.email, phone: owner.phone, lastName: owner.lastName });
    const made = await create(second);
    const result = await change(made.key, { ...second, firstName: "Intruder", phone: "+14155579999" }, { known: [sha(made.text)] });
    expect(result.status).toBe(200);
    const after = await lead(made.id);
    expect(after.contact.firstName).toBe("Jane");
    expect(after.contact.primaryPhone).toBe(owner.phone);
    expect((await notes(made.id)).some((n) => /NOT applied|Nothing on the lead was changed/.test(n.body))).toBe(true);

    const other = request();
    await create(other);
    const mine = request();
    const fresh = await create(mine);
    const taken = await change(fresh.key, { ...mine, phone: other.phone }, { known: [sha(fresh.text)] });
    expect(taken.outcome).toBe("updated");
    expect((await lead(fresh.id)).contact.primaryPhone).toBe(mine.phone);
    expect((await notes(fresh.id))[0].body).toContain("belongs to another contact");
  });

  it("a request kept without versions, an unknown key and another company's lead cannot be changed", async () => {
    const original = request();
    const made = await create(original);
    await prisma.leadSubmissionRevision.deleteMany({ where: { leadId: made.id } });
    expect((await change(made.key, { ...original, adults: 2 }, { known: [sha(made.text)] })).status).toBe(409);
    expect((await change(`${TAG}-unknown-key`, original, { known: [sha(made.text)] })).status).toBe(404);
    const other = `other-${TAG}`;
    await prisma.company.create({ data: { id: other, name: "Other", signatureTemplate: "R" } });
    vi.stubEnv("WEBSITE_API_COMPANY_ID", other);
    expect((await change(made.key, { ...original, adults: 2 }, { known: [sha(made.text)], sign: { company: other } })).status).toBe(404);
    vi.stubEnv("WEBSITE_API_COMPANY_ID", "");
    await prisma.company.delete({ where: { id: other } });
    expect(deriveId(made.key)).toBe(made.id);
    expect((await lead(made.id)).adults).toBe(1);
  });

  it("refuses everything that is not a signed, well formed change from the website's server", async () => {
    const original = request();
    const made = await create(original);
    const body = { ...original, adults: 2 };
    const known = [sha(made.text)];
    const cases: Array<[string, PutOptions, number]> = [
      ["no signature", { known, sign: null }, 401],
      ["signed as a creation", { known, sign: { signedMethod: "POST", signedPath: PATH } }, 401],
      ["signed for another key", { known, sign: { signedPath: `${PATH}/${TAG}-someone-else` } }, 401],
      ["body altered after signing", { known, sign: { signedBody: JSON.stringify(original) } }, 401],
      ["wrong secret", { known, sign: { secret: "x".repeat(40) } }, 401],
      ["wrong key", { known, auth: `Bearer ${"w".repeat(48)}` }, 401],
      ["no If-Match", { known: null }, 428],
      ["empty If-Match", { known: [] }, 428],
      ["malformed If-Match", { known: ["abc"] }, 428],
      ["too many versions", { known: Array.from({ length: 11 }, () => sha("x")) }, 428],
      ["through the public edge", { known, headers: { "cf-connecting-ip": "203.0.113.9" } }, 404],
    ];
    for (const [name, options, status] of cases) expect((await change(made.key, body, options)).status, name).toBe(status);
    expect((await change(made.key, { ...body, status: "BOOKED" }, { known })).status, "unknown field").toBe(400);
    expect((await change(made.key, "not json", { known })).status).toBe(400);
    expect((await change(made.key, JSON.stringify({ ...body, additionalNotes: "x".repeat(40_000) }), { known })).status).toBe(413);
    expect((await lead(made.id)).adults).toBe(1);

    const accepted = await change(made.key, body, { known });
    expect(accepted.status).toBe(200);
    const replayed = await change(made.key, accepted.text, { known, replay: accepted.signature });
    expect(replayed.status, "a captured request cannot be sent again").toBe(401);
  });
});
