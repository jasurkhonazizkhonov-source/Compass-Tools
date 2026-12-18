// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE proof that nothing automated is sent from a deactivated account, and that nothing is lost: sequence enrollments wait (and go out after reactivation or
// a new owner), campaigns pause, task reminders are not mailed, and no new enrollment, queueing or resume starts from that account. Gmail itself is a recording fake;
// the sweep, the campaign worker, the readiness check and the actions are the real code. Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.SEQUENCE_SENDS_PER_MINUTE = "50";
  process.env.CAMPAIGN_DAILY_LIMIT = "400";
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
}

let currentActor: Record<string, unknown> | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const outbox = vi.hoisted(() => [] as Array<{ accountId: string; to: string }>);
vi.mock("@/server/email/service", () => ({ sendEmail: vi.fn(async (a: { accountId: string; to: string }) => (outbox.push({ accountId: a.accountId, to: a.to }), { ok: true as const, messageId: `m-${outbox.length}` })) }));
vi.mock("@/server/queries/company", () => ({
  getCompanyForAccountId: vi.fn(async () => ({ id: "x", name: "Test Co", website: null, phone: null, brandColor: "#1c3a5e", logoEmailUrl: "", logoWebUrl: "", logoIconUrl: "", signatureTemplate: "" })),
}));
vi.mock("@/server/queries/gmail-connection", () => ({ getGmailConnectionState: vi.fn(async () => "CONNECTED") }));

const TAG = `off-${Date.now()}`;
const COMPANY = `co-${TAG}`;

describe.skipIf(!enabled)("a deactivated account sends nothing - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let sweep: typeof import("@/server/due-sequence-steps");
  const ids: Record<string, string> = {};
  const contacts: string[] = [];
  const enrollments: Record<string, { id: string; to: string; due: Date }> = {};

  const account = async (name: string, status: "ACTIVE" | "INACTIVE", role = "TRAVEL_AGENT") => {
    const a = await prisma.account.create({ data: { fullName: name, email: `${name}-${TAG}@example.test`, role: role as never, status, companyId: COMPANY } });
    await prisma.gmailConnection.create({ data: { accountId: a.id, googleEmail: a.email, scopes: ["https://www.googleapis.com/auth/gmail.send"], encryptedRefreshToken: "not-a-real-token" } });
    ids[name] = a.id;
  };
  const enrol = async (name: string, spec: { agent?: string | null; owner?: string | null; enrolledBy?: string; lead: boolean }) => {
    const to = `${name}-${TAG}@customer.example.test`.toLowerCase();
    const contact = await prisma.contact.create({ data: { firstName: name, lastName: "Customer", companyId: COMPANY, primaryEmail: to, ownerId: spec.owner ? ids[spec.owner] : null, emails: { create: { email: to, isPrimary: true } } } });
    contacts.push(contact.id);
    const lead = spec.lead ? await prisma.lead.create({ data: { contactId: contact.id, source: "PHONE", assignedAgentId: spec.agent ? ids[spec.agent] : null } }) : null;
    const due = new Date(Date.now() - 60_000);
    const row = await prisma.sequenceEnrollment.create({ data: { sequenceId: ids.sequence, contactId: contact.id, leadId: lead?.id ?? null, enrolledById: spec.enrolledBy ? ids[spec.enrolledBy] : null, nextSendAt: due } });
    enrollments[name] = { id: row.id, to, due };
  };
  const row = (name: string) => prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: enrollments[name].id }, include: { stepLogs: true } });
  const sentTo = () => outbox.map((m) => m.to).filter((to) => to.includes(TAG)).sort();
  const addresses = (...names: string[]) => names.map((n) => enrollments[n].to).sort();

  const HELD = ["leadOfLeaver", "contactOfLeaver", "unownedEnrolledByLeaver"];
  const SENT = ["leadOfStayer", "contactOfStayerEnrolledByLeaver"];

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    sweep = await import("@/server/due-sequence-steps");
    await prisma.company.create({ data: { id: COMPANY, name: "Deactivation Co", signatureTemplate: "Regards" } });
    await account("leaver", "INACTIVE");
    await account("stayer", "ACTIVE");
    await account("admin", "ACTIVE", "ADMIN");
    ids.sequence = (await prisma.sequence.create({ data: { name: TAG, createdById: ids.stayer, steps: { create: [{ order: 0, subject: "One", body: "Hello", delayMinutes: 0 }, { order: 1, subject: "Two", body: "Again", delayMinutes: 1440 }] } } })).id;
    await enrol("leadOfLeaver", { lead: true, agent: "leaver", enrolledBy: "stayer" });
    await enrol("contactOfLeaver", { lead: false, owner: "leaver", enrolledBy: "stayer" });
    await enrol("unownedEnrolledByLeaver", { lead: false, enrolledBy: "leaver" });
    await enrol("leadOfStayer", { lead: true, agent: "stayer", enrolledBy: "leaver" });
    // The sender of a contact-only enrollment is the contact's owner, whoever enrolled it.
    await enrol("contactOfStayerEnrolledByLeaver", { lead: false, owner: "stayer", enrolledBy: "leaver" });
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    const people = [ids.leaver, ids.stayer, ids.admin];
    await prisma.marketingCampaign.deleteMany({ where: { companyId: COMPANY } });
    await prisma.subscriber.deleteMany({ where: { companyId: COMPANY } });
    await prisma.sequenceEnrollment.deleteMany({ where: { sequenceId: ids.sequence } });
    await prisma.sequence.deleteMany({ where: { id: ids.sequence } });
    await prisma.notification.deleteMany({ where: { accountId: { in: people } } });
    await prisma.task.deleteMany({ where: { assigneeId: { in: people } } });
    await prisma.activity.deleteMany({ where: { contactId: { in: contacts } } });
    await prisma.lead.deleteMany({ where: { contactId: { in: contacts } } });
    await prisma.contact.deleteMany({ where: { id: { in: contacts } } });
    await prisma.gmailConnection.deleteMany({ where: { accountId: { in: people } } });
    await prisma.account.deleteMany({ where: { id: { in: people }, auditLogs: { none: {} } } }).catch(() => undefined);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    outbox.length = 0;
  });

  it("the sweep sends only for active senders; a deactivated sender's enrollments wait untouched and say why", async () => {
    await sweep.runDueSequenceSteps();
    expect(sentTo()).toEqual(addresses(...SENT));
    expect(outbox.some((m) => m.accountId === ids.leaver)).toBe(false);
    for (const name of HELD) {
      const r = await row(name);
      expect([name, r.status, r.currentStepIdx, r.nextSendAt?.getTime(), r.stepLogs.length, r.waitReason]).toEqual([name, "ACTIVE", 0, enrollments[name].due.getTime(), 0, "SENDER_DEACTIVATED"]);
    }
    // Asking for one by id (Retry, the approval flow) does not get round it.
    await sweep.runDueSequenceSteps({ enrollmentIds: HELD.map((n) => enrollments[n].id) });
    expect(sentTo()).toEqual(addresses(...SENT));
  });

  it("no new enrollment can be started from the account: the readiness check refuses it with the reason", async () => {
    const { checkGmailSendReadiness } = await import("@/server/email/gmail-send");
    const verdict = await checkGmailSendReadiness(ids.leaver);
    expect(verdict).toMatchObject({ ready: false, code: "NOT_CONNECTED" });
    expect((verdict as { error: string }).error).toMatch(/deactivated/);
    // The stored connection is left alone, so reactivation restores it.
    expect((await prisma.gmailConnection.findUniqueOrThrow({ where: { accountId: ids.leaver } })).status).toBe("CONNECTED");
  });

  it("a new owner releases a waiting enrollment at the next sweep, and reactivation releases the rest", async () => {
    await prisma.contact.update({ where: { id: (await row("contactOfLeaver")).contactId }, data: { ownerId: ids.stayer } });
    await sweep.runDueSequenceSteps();
    expect(sentTo()).toEqual(addresses("contactOfLeaver"));
    expect((await row("contactOfLeaver")).waitReason).toBeNull();

    outbox.length = 0;
    await prisma.account.update({ where: { id: ids.leaver }, data: { status: "ACTIVE" } });
    await sweep.runDueSequenceSteps();
    expect(sentTo()).toEqual(addresses("leadOfLeaver", "unownedEnrolledByLeaver"));
    for (const name of ["leadOfLeaver", "unownedEnrolledByLeaver"]) {
      const r = await row(name);
      expect([name, r.currentStepIdx, r.waitReason]).toEqual([name, 1, null]);
    }
    await prisma.account.update({ where: { id: ids.leaver }, data: { status: "INACTIVE" } });
  });

  it("a deactivated author's campaign is paused before anything is claimed, and cannot be queued or resumed", async () => {
    const worker = await import("@/server/marketing/campaign-worker");
    const delivery = await import("@/server/actions/campaign-delivery");
    await prisma.subscriber.create({ data: { companyId: COMPANY, email: `subscriber-${TAG}@example.test`, consentBasis: "CUSTOMER_OPT_IN" } }); // a marketing subscriber must have a recorded basis to be sent to (the database default is the non-sendable STAFF_ENTERED)
    const make = async (status: "QUEUED" | "DRAFT" | "PAUSED") =>
      (await prisma.marketingCampaign.create({ data: { companyId: COMPANY, name: `${status} ${TAG}`, subject: "News", htmlContent: "<p>News</p>", createdById: ids.leaver, status, queuedAt: new Date(0) } })).id;
    const [queued, draft, paused] = [await make("QUEUED"), await make("DRAFT"), await make("PAUSED")];

    await worker.processCampaignNow(queued);
    const after = await prisma.marketingCampaign.findUniqueOrThrow({ where: { id: queued }, include: { sends: true } });
    expect(after.status).toBe("PAUSED");
    expect(after.sends.map((s) => [s.status, s.attempts])).toEqual([["PENDING", 0]]);

    currentActor = { id: ids.admin, role: "ADMIN", companyId: COMPANY, status: "ACTIVE", fullName: "admin", email: `admin-${TAG}@example.test` };
    expect(await delivery.queueCampaign(draft)).toMatchObject({ ok: false, error: expect.stringMatching(/deactivated/) });
    for (const id of [paused, queued]) expect(await delivery.resumeCampaignDelivery(id)).toMatchObject({ ok: false, error: expect.stringMatching(/deactivated/) });
    expect((await prisma.marketingCampaign.findMany({ where: { id: { in: [queued, draft, paused] } }, orderBy: { name: "asc" }, select: { status: true } })).map((c) => c.status)).toEqual(["DRAFT", "PAUSED", "PAUSED"]);
    expect(outbox).toEqual([]);

    // Active again: resuming works and the campaign goes out.
    await prisma.account.update({ where: { id: ids.leaver }, data: { status: "ACTIVE" } });
    expect(await delivery.resumeCampaignDelivery(queued)).toMatchObject({ ok: true });
    await worker.processCampaignNow(queued);
    expect(sentTo()).toEqual([`subscriber-${TAG}@example.test`]);
    await prisma.account.update({ where: { id: ids.leaver }, data: { status: "INACTIVE" } });
  });

  it("the send itself refuses a deactivated account, whatever asked for it, before anything is requested from Google", async () => {
    // The real send function (the email service in front of it is the fake used elsewhere in this file). Staff-clicked quote e-mails reach it directly.
    const { sendViaGmail } = await import("@/server/email/gmail-send");
    const network = vi.spyOn(globalThis, "fetch");
    const refused = await sendViaGmail({ accountId: ids.leaver, to: "customer@example.test", subject: "Quote", html: "<p>Quote</p>" });
    expect(refused).toMatchObject({ ok: false, code: "NOT_CONNECTED", senderDeactivated: true, error: expect.stringMatching(/deactivated/) });
    expect(network).not.toHaveBeenCalled();
    // An active account with the same stored connection is not caught by this rule (here it stops later, at the unreadable test token).
    const active = await sendViaGmail({ accountId: ids.stayer, to: "customer@example.test", subject: "Quote", html: "<p>Quote</p>" });
    expect(active).toMatchObject({ ok: false, code: "REAUTH_REQUIRED" });
    expect(active).not.toHaveProperty("senderDeactivated");
    network.mockRestore();
  });

  it("a sender deactivated between the pick-up and the send leaves the step waiting, not failed", async () => {
    const { sendEmail } = await import("@/server/email/service");
    await enrol("deactivatedMidRun", { lead: true, agent: "stayer", enrolledBy: "stayer" });
    vi.mocked(sendEmail).mockImplementationOnce(async () => ({ ok: false as const, code: "NOT_CONNECTED" as const, error: "deactivated", senderDeactivated: true }));
    await sweep.runDueSequenceSteps({ enrollmentIds: [enrollments.deactivatedMidRun.id] });
    const r = await row("deactivatedMidRun");
    expect([r.status, r.currentStepIdx, r.nextSendAt?.getTime(), r.waitReason]).toEqual(["ACTIVE", 0, enrollments.deactivatedMidRun.due.getTime(), "SENDER_DEACTIVATED"]);
    expect(outbox).toEqual([]);
    // The attempt is in the history but counts neither as sent nor as a failure: the next sweep sends the step.
    await sweep.runDueSequenceSteps({ enrollmentIds: [enrollments.deactivatedMidRun.id] });
    expect(sentTo()).toEqual(addresses("deactivatedMidRun"));
    expect((await row("deactivatedMidRun")).currentStepIdx).toBe(1);
  });

  it("a task reminder is recorded for the deactivated assignee but not mailed from their account", async () => {
    const { runDueTaskNotifications } = await import("@/server/due-task-notifications");
    const mine = await prisma.task.create({ data: { title: `leaver ${TAG}`, assigneeId: ids.leaver, dueAt: new Date(Date.now() - 3_600_000) } });
    const theirs = await prisma.task.create({ data: { title: `stayer ${TAG}`, assigneeId: ids.stayer, dueAt: new Date(Date.now() - 3_600_000) } });
    // The reminder pass takes 50 tasks at a time; other leftovers in this disposable database may come first.
    for (let i = 0; i < 20 && (await prisma.task.count({ where: { id: { in: [mine.id, theirs.id] }, dueNotifiedAt: null } })) > 0; i++) await runDueTaskNotifications();
    expect(outbox.filter((m) => m.accountId === ids.leaver)).toEqual([]);
    expect(outbox.filter((m) => m.accountId === ids.stayer)).toHaveLength(1);
    expect(await prisma.notification.count({ where: { taskId: mine.id } })).toBe(1);
  });
});
