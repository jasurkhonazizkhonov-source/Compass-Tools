// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE proof, 24 Dec 2026, of three things about marketing e-mail that no other test pins together: (1) an Administrator's attestation is recorded as evidence AND audited,
// without an address in the audit; (2) an unsubscribe link only ever affects its own company, enrollment and address; (3) after it, that address is out of every marketing audience
// of that company and the person's other companies are untouched. Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}

type Actor = { id: string; role: string; companyId: string; status: string; fullName: string; email: string };
let actor: Actor | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => actor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const TAG = `mcu-${Date.now()}`;

describe.skipIf(!enabled)("marketing consent and unsubscribe — real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  const companyIds = [`${TAG}-a`, `${TAG}-b`];
  const shared = `shared-${TAG}@example.test`;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    for (const id of companyIds) await prisma.company.create({ data: { id, name: `Co ${id}`, signatureTemplate: "x" } });
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    for (const companyId of companyIds) {
      await prisma.auditLog.deleteMany({ where: { entityType: "Company", entityId: companyId } }).catch(() => undefined);
      await prisma.subscriber.deleteMany({ where: { companyId } });
      await prisma.contact.deleteMany({ where: { companyId } });
      await prisma.account.deleteMany({ where: { companyId } });
      await prisma.company.delete({ where: { id: companyId } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  });

  it("an Administrator's list is recorded as evidence (who, when, the exact words) and audited with counts only", async () => {
    const admin = await prisma.account.create({ data: { fullName: "Ada Admin", email: `admin-${TAG}@example.test`, role: "ADMIN", status: "ACTIVE", companyId: companyIds[0] } });
    actor = { id: admin.id, role: "ADMIN", companyId: companyIds[0], status: "ACTIVE", fullName: admin.fullName, email: admin.email };
    const typed = `typed-${TAG}@example.test`;
    await prisma.subscriber.create({ data: { companyId: companyIds[0], email: typed, consentBasis: "STAFF_ENTERED" } });
    const { createBulkSubscribers } = await import("@/server/actions/subscribers");
    const { SUBSCRIBE_IMPORT_LABEL } = await import("@/lib/subscriber-opt-in");

    const fresh = `fresh-${TAG}@example.test`;
    const result = await createBulkSubscribers(`${fresh}\n${typed}`, true);
    expect(result).toMatchObject({ created: 1, qualified: 1 });

    const rows = await prisma.subscriber.findMany({ where: { companyId: companyIds[0], email: { in: [fresh, typed] } } });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ status: "SUBSCRIBED", consentBasis: "STAFF_ATTESTED", consentRecordedById: admin.id, consentWording: SUBSCRIBE_IMPORT_LABEL });
      expect(row.consentRecordedAt).toBeInstanceOf(Date);
    }
    const audit = await prisma.auditLog.findMany({ where: { entityType: "Company", entityId: companyIds[0], action: "SUBSCRIBERS_ADDED_BY_ADMIN" } });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorId).toBe(admin.id);
    expect(audit[0].metadata).toMatchObject({ source: "bulk_import", consentBasis: "STAFF_ATTESTED", added: 1, qualified: 1 });
    expect(JSON.stringify(audit[0].metadata)).not.toMatch(/@|example\.test/); // never an address

    // without the Administrator's statement nothing is created and nothing is audited
    const before = await prisma.auditLog.count({ where: { entityType: "Company", entityId: companyIds[0], action: "SUBSCRIBERS_ADDED_BY_ADMIN" } });
    await expect(createBulkSubscribers(`another-${TAG}@example.test`, false)).rejects.toThrow(/agreed to receive marketing emails/);
    expect(await prisma.auditLog.count({ where: { entityType: "Company", entityId: companyIds[0], action: "SUBSCRIBERS_ADDED_BY_ADMIN" } })).toBe(before);
  });

  it("an enrollment's unsubscribe link stops THAT company's sequences and removes the address from THAT company's marketing audience, and nothing of the other company's", async () => {
    const make = async (companyId: string) => {
      const contact = await prisma.contact.create({ data: { firstName: "Same", lastName: "Person", primaryEmail: shared, companyId } });
      const lead = await prisma.lead.create({ data: { contactId: contact.id, source: "WEBSITE", status: "ATTEMPTING_TO_CONTACT" } });
      const sequence = await prisma.sequence.create({ data: { name: `Seq ${companyId}` } });
      const enrollment = await prisma.sequenceEnrollment.create({ data: { sequenceId: sequence.id, contactId: contact.id, leadId: lead.id, status: "ACTIVE", nextSendAt: new Date(Date.now() + 3_600_000) } });
      await prisma.subscriber.create({ data: { companyId, email: shared, consentBasis: "CUSTOMER_OPT_IN", consentRecordedAt: new Date() } });
      return enrollment;
    };
    const a = await make(companyIds[0]);
    const b = await make(companyIds[1]);
    const { POST } = await import("@/app/api/public/sequence-unsubscribe/route");
    const { marketableSubscriberWhere } = await import("@/lib/subscriber-opt-in");
    const audience = async (companyId: string) => (await prisma.subscriber.count({ where: { ...marketableSubscriberWhere(companyId), email: shared } }));
    expect(await audience(companyIds[0])).toBe(1);
    expect(await audience(companyIds[1])).toBe(1);

    const send = (id: string) => POST(new Request("http://localhost/api/public/sequence-unsubscribe", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `enrollment=${encodeURIComponent(id)}` }));
    expect((await send(a.id)).status).toBe(200);

    expect((await prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("UNSUBSCRIBED");
    expect((await prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("ACTIVE"); // the other company's enrollment of the same address
    expect(await audience(companyIds[0])).toBe(0);
    expect(await audience(companyIds[1])).toBe(1);
    expect((await prisma.subscriber.findFirstOrThrow({ where: { companyId: companyIds[0], email: shared } })).status).toBe("UNSUBSCRIBED");
    expect((await prisma.subscriber.findFirstOrThrow({ where: { companyId: companyIds[1], email: shared } })).status).toBe("SUBSCRIBED");

    // repeating it, or an unknown value, changes nothing
    await send(a.id);
    expect((await send("not-an-enrollment")).status).toBeLessThan(500);
    expect((await prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("ACTIVE");
    expect(await audience(companyIds[1])).toBe(1);
  });
});
