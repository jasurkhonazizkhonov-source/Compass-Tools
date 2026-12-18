// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// REAL-DATABASE proof of the older "Continue Sending" campaign batch under concurrency: one batch per sending mailbox at a time, the per-minute pace and the
// 24-hour limit hold across simultaneous requests, and nobody is emailed twice. Gmail is a recording fake. Runs only when INTEGRATION_DATABASE_URL points at a
// DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

let currentActor: Record<string, unknown> | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const outbox = vi.hoisted(() => [] as string[]);
vi.mock("@/server/email/service", () => ({
  sendEmail: vi.fn(async (a: { to: string }) => {
    await new Promise((r) => setTimeout(r, 15)); // long enough for the other requests to run alongside
    outbox.push(a.to);
    return { ok: true as const, messageId: `m-${outbox.length}` };
  }),
}));
vi.mock("@/server/queries/company", () => ({
  getCompanyForAccountId: vi.fn(async () => ({ id: "x", name: "Test Co", website: null, phone: null, brandColor: "#1c3a5e", logoEmailUrl: "", logoWebUrl: "", logoIconUrl: "", signatureTemplate: "" })),
}));

const TAG = `batch-${Date.now()}`;

describe.skipIf(!enabled)("the older manual campaign batch under concurrency - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let actions: typeof import("@/server/actions/marketing-campaigns");
  let n = 0;

  /** A company of its own with an Admin mailbox, `subscribers` subscribers and one campaign already being sent by the manual path. */
  async function setUp(subscribers: number) {
    const key = `${TAG}-${++n}`;
    await prisma.company.create({ data: { id: key, name: "Batch Co", signatureTemplate: "Regards" } });
    const admin = await prisma.account.create({ data: { fullName: "Batch Admin", email: `admin-${key}@example.test`, role: "ADMIN", status: "ACTIVE", companyId: key } });
    await prisma.subscriber.createMany({ data: Array.from({ length: subscribers }, (_, i) => ({ companyId: key, email: `s${i}-${key}@example.test`, consentBasis: "CUSTOMER_OPT_IN" as const })) }); // a marketing subscriber must have a recorded basis to be sent to (the database default is the non-sendable STAFF_ENTERED)
    const campaign = await prisma.marketingCampaign.create({ data: { companyId: key, name: key, subject: "News", htmlContent: "<p>News</p>", createdById: admin.id, status: "SENDING" } });
    currentActor = { id: admin.id, role: "ADMIN", companyId: key, status: "ACTIVE", fullName: admin.fullName, email: admin.email };
    return { company: key, admin, campaign: campaign.id };
  }
  const click = (campaign: string, times: number) => Promise.all(Array.from({ length: times }, () => actions.sendMarketingCampaign(campaign)));
  const total = (answers: { sent: number }[]) => answers.reduce((sum, a) => sum + a.sent, 0);

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    actions = await import("@/server/actions/marketing-campaigns");
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!prisma) return;
    await prisma.marketingCampaign.deleteMany({ where: { companyId: { startsWith: TAG } } });
    await prisma.subscriber.deleteMany({ where: { companyId: { startsWith: TAG } } });
    await prisma.emailLog.deleteMany({ where: { fromEmail: { contains: TAG } } });
    await prisma.account.deleteMany({ where: { companyId: { startsWith: TAG }, auditLogs: { none: {} } } }).catch(() => undefined);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    outbox.length = 0;
    vi.unstubAllEnvs();
  });

  it("eight simultaneous clicks send one paced batch: the limit is not multiplied and nobody gets it twice", async () => {
    vi.stubEnv("CAMPAIGN_SENDS_PER_MINUTE", "6");
    const { campaign, admin } = await setUp(30);
    const answers = await click(campaign, 8);
    expect([total(answers), outbox.length, new Set(outbox).size]).toEqual([6, 6, 6]);
    expect(answers.filter((a) => a.busy)).toHaveLength(7);
    // The next click in the same minute starts nothing, and the lease was given back.
    expect((await click(campaign, 1))[0]).toMatchObject({ sent: 0, busy: false, paceLimitReached: true, remaining: 24 });
    expect(await prisma.rateLimitCounter.count({ where: { key: `lease:campaign-batch:${admin.id}` } })).toBe(0);
  }, 60_000);

  it("the 24-hour limit holds across repeated simultaneous clicks", async () => {
    vi.stubEnv("CAMPAIGN_SENDS_PER_MINUTE", "600");
    vi.stubEnv("CAMPAIGN_DAILY_LIMIT", "4");
    const { campaign } = await setUp(12);
    const answers = [...(await click(campaign, 5)), ...(await click(campaign, 5))];
    expect([total(answers), outbox.length]).toEqual([4, 4]);
    expect((await click(campaign, 1))[0]).toMatchObject({ sent: 0, dailyLimitReached: true, remaining: 8 });
  }, 60_000);

  it("a lease left by a batch that died is taken over once it has expired, not before", async () => {
    vi.stubEnv("CAMPAIGN_SENDS_PER_MINUTE", "600");
    const { campaign, admin } = await setUp(2);
    const key = `lease:campaign-batch:${admin.id}`;
    await prisma.rateLimitCounter.create({ data: { key, count: 1, expiresAt: new Date(Date.now() + 60_000) } });
    expect((await click(campaign, 1))[0]).toMatchObject({ sent: 0, busy: true });
    await prisma.rateLimitCounter.update({ where: { key }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect((await click(campaign, 1))[0]).toMatchObject({ sent: 2, busy: false, done: true });
  }, 60_000);
});
