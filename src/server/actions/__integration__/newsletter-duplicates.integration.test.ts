// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// REAL-DATABASE proof of "one newsletter per address" (21 Dec 2026): the website sign-up and the staff paths, any letter case, concurrent requests, and that signing up
// again never changes what is stored. Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

let actor: { id: string; role: string; companyId: string; status: string; fullName: string; email: string } | null = null;
const notify = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => actor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/server/admin-notifications", () => ({ notifyNewSubscriber: (...a: unknown[]) => notify(...a) }));

const TAG = `nd${Date.now()}`;
const HOME = `home-${TAG}`;
const OTHER = `other-${TAG}`;
const at = (name: string) => `${name}-${TAG}@example.test`;

describe.skipIf(!enabled)("one newsletter per address — real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let POST: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ POST } = await import("@/app/api/public/subscribe/route"));
    await prisma.company.create({ data: { id: HOME, name: "Home Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER, name: "Other Co", signatureTemplate: "Regards" } });
    const a = await prisma.account.create({ data: { fullName: "Ada Admin", email: at("admin"), role: "ADMIN", status: "ACTIVE", companyId: HOME } });
    actor = { id: a.id, role: "ADMIN", companyId: HOME, status: "ACTIVE", fullName: a.fullName, email: a.email };
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.marketingCampaign.deleteMany({ where: { companyId: HOME } });
    await prisma.subscriber.deleteMany({ where: { companyId: { in: [HOME, OTHER] } } });
    await prisma.$disconnect();
  });

  async function signUp(email: string, companyId = HOME) {
    const res = await POST(new Request("http://localhost/api/public/subscribe", { method: "POST", body: JSON.stringify({ companyId, email, source: "website" }), headers: { "content-type": "application/json" } }));
    return res.json();
  }
  const rows = (email: string, companyId = HOME) => prisma.subscriber.findMany({ where: { companyId, email: { in: [email], mode: "insensitive" } } });

  it("a new address is added once; the same address in other letter case or with spaces is 'already registered' and changes nothing", async () => {
    expect(await signUp(at("jane"))).toEqual({ ok: true });
    const [first] = await rows(at("jane"));
    expect(first).toMatchObject({ status: "SUBSCRIBED", consentBasis: "CUSTOMER_OPT_IN" });
    expect(await signUp(`  ${at("jane").toUpperCase()}  `)).toEqual({ ok: true, alreadyRegistered: true });
    expect(await rows(at("jane"))).toEqual([first]);
  });

  it("eight sign-ups of one new address at once add one row and notify staff once", async () => {
    notify.mockClear();
    const answers = await Promise.all(Array.from({ length: 8 }, () => signUp(at("burst"))));
    expect(answers.every((a) => a.ok === true)).toBe(true);
    expect(answers.filter((a) => !a.alreadyRegistered)).toHaveLength(1);
    expect(await rows(at("burst"))).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it.each(["STAFF_ENTERED", "LEGACY_UNVERIFIED", "STAFF_ATTESTED"] as const)("an address staff added (%s) is reported as registered and keeps its consent basis", async (consentBasis) => {
    const email = at(consentBasis.toLowerCase());
    const before = await prisma.subscriber.create({ data: { companyId: HOME, email, consentBasis, source: "staff" } });
    expect(await signUp(email)).toEqual({ ok: true, alreadyRegistered: true });
    expect(await rows(email)).toEqual([before]);
  });

  it.each(["UNSUBSCRIBED", "SUPPRESSED"] as const)("an address that is %s stays so, and the answer does not say which it is", async (status) => {
    const email = at(status.toLowerCase());
    const before = await prisma.subscriber.create({ data: { companyId: HOME, email, status, unsubscribedAt: new Date("2026-01-01T00:00:00Z"), unsubscribeReason: "too many" } });
    expect(await signUp(email.toUpperCase())).toEqual({ ok: true });
    expect(await rows(email)).toEqual([before]);
    expect(await prisma.auditLog.count({ where: { entityId: before.id, action: "SUBSCRIBER_RESUBSCRIBE_BLOCKED" } })).toBe(1);
  });

  it("each company has its own list", async () => {
    expect(await signUp(at("jane"), OTHER)).toEqual({ ok: true });
    expect(await rows(at("jane"), OTHER)).toHaveLength(1);
    expect(await rows(at("jane"))).toHaveLength(1);
  });

  it("the staff bulk add never duplicates or reactivates, whatever the letter case", async () => {
    const { createBulkSubscribers } = await import("@/server/actions/subscribers");
    const pasted = [at("jane").toUpperCase(), at("jane"), at("unsubscribed").toUpperCase(), at("fresh"), ` ${at("FRESH")} `].join("\n");
    const [a, b] = await Promise.all([createBulkSubscribers(pasted, true), createBulkSubscribers(pasted, true)]);
    expect(a.created + b.created).toBeGreaterThanOrEqual(1);
    expect(await rows(at("fresh"))).toHaveLength(1);
    expect(await rows(at("jane"))).toHaveLength(1);
    expect((await rows(at("unsubscribed")))[0].status).toBe("UNSUBSCRIBED");
  });

  it("older rows that differ only in letter case are mailed once", async () => {
    const { marketableSubscriberWhere } = await import("@/lib/subscriber-opt-in");
    const { duplicateAddressSubscriberIds } = await import("@/server/marketing/duplicate-addresses");
    const { snapshotAudienceChunk } = await import("@/server/marketing/campaign-worker");
    for (const email of [at("Twin"), at("twin").toLowerCase()]) await prisma.subscriber.create({ data: { companyId: HOME, email, consentBasis: "CUSTOMER_OPT_IN" } });
    const eligible = await prisma.subscriber.findMany({ where: marketableSubscriberWhere(HOME), select: { email: true } });
    const distinct = new Set(eligible.map((r) => r.email.toLowerCase())).size;
    expect(await duplicateAddressSubscriberIds(HOME)).toHaveLength(eligible.length - distinct);
    const campaign = await prisma.marketingCampaign.create({ data: { companyId: HOME, createdById: actor!.id, name: "n", subject: "s", htmlContent: "<p>x</p>", status: "SENDING" } });
    expect(await snapshotAudienceChunk(campaign.id, HOME, null)).toBe(distinct);
    const sends = await prisma.marketingCampaignSend.findMany({ where: { campaignId: campaign.id }, select: { subscriber: { select: { email: true } } } });
    expect(new Set(sends.map((s) => s.subscriber.email.toLowerCase())).size).toBe(sends.length);
  });
});
