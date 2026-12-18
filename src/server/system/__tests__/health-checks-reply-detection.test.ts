import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The System Health row for automatic stopping when a customer replies. It is a READ-ONLY diagnostic: it names the staff whose Gmail was connected before the reply-detection
// permission existed (or who did not allow it), counts every connected mailbox without it, and never contacts Gmail or changes a connection. Prisma is stubbed.
const METADATA = "https://www.googleapis.com/auth/gmail.metadata";
const SEND = "https://www.googleapis.com/auth/gmail.send";

const state = {
  leadsWithEnrollments: [] as Array<{ assignedAgentId: string }>,
  contactOnly: [] as Array<{ enrolledById: string; contact: { ownerId: string | null } }>,
  accounts: {} as Record<string, string>,
  connections: [] as Array<{ accountId: string; status: string; scopes: string[]; inboundError: string | null; inboundCheckedAt: Date | null; updatedAt: Date; account: { fullName: string } }>,
};
vi.mock("@/lib/prisma", () => ({
  prisma: {
    lead: { findMany: vi.fn(async () => state.leadsWithEnrollments) },
    sequenceEnrollment: { findMany: vi.fn(async () => state.contactOnly) },
    account: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, fullName: state.accounts[id] ?? "Unknown Person" }))) },
    gmailConnection: {
      findMany: vi.fn(async ({ where }: { where: { accountId: { in: string[] }; status: string | { not: string } } }) =>
        state.connections.filter((c) => where.accountId.in.includes(c.accountId) && (typeof where.status === "string" ? c.status === where.status : c.status !== where.status.not))),
      count: vi.fn(async () => state.connections.filter((c) => c.status === "CONNECTED" && !c.scopes.includes(METADATA)).length),
    },
  },
}));

import { markPollerStarted, markSweepFinished, resetSchedulerStatusForTests } from "@/server/scheduler-status";
import { checkSequenceReplyDetection } from "../health-checks";

const NOW = Date.UTC(2026, 11, 6, 12);
const fact = (r: Awaited<ReturnType<typeof checkSequenceReplyDetection>>, label: string) => r.facts?.find((f) => f.label === label)?.value;
const connection = (accountId: string, fullName: string, scopes: string[], extra: Partial<(typeof state.connections)[number]> = {}) => ({ accountId, status: "CONNECTED", scopes, inboundError: null, inboundCheckedAt: new Date(NOW - 60_000), updatedAt: new Date(NOW - 60_000), account: { fullName }, ...extra });

beforeEach(() => {
  resetSchedulerStatusForTests();
  vi.stubEnv("DISABLE_IN_PROCESS_POLLER", "");
  state.leadsWithEnrollments = [];
  state.contactOnly = [];
  state.connections = [];
  state.accounts = {};
});
afterEach(() => vi.unstubAllEnvs());

describe("System Health - Reply detection", () => {
  it("nothing running: healthy, nothing to watch", async () => {
    state.connections = [connection("a1", "Old Setup", [SEND])];
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("HEALTHY");
    expect(fact(r, "Mailboxes sending active sequences")).toBe("0");
    expect(fact(r, "All connected mailboxes without the permission")).toBe("1"); // a mailbox that will start without reply detection is still counted
  });

  it("a sending mailbox connected before the permission existed: a warning that names the person and says the replies are NOT stopped automatically", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }, { assignedAgentId: "a2" }];
    state.connections = [connection("a1", "Early Connector", [SEND]), connection("a2", "Recent Connector", [SEND, METADATA])];
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(r.classification).toBe("manual_action");
    expect(r.summary).toMatch(/1 mailbox\(es\).*cannot see replies.*NOT stopped automatically/);
    expect(r.action).toMatch(/reconnects Gmail.*view email metadata/);
    expect(fact(r, "Mailboxes without the permission")).toBe("1");
    expect(fact(r, "Who must reconnect Gmail")).toBe("Early Connector");
    expect(fact(r, "Mailboxes that can detect replies")).toBe("1");
    // the diagnostic names staff only: never an address, subject or message
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });

  it("contact-only enrolments are watched too: the contact's owner, else the person who enrolled them", async () => {
    state.contactOnly = [{ enrolledById: "a1", contact: { ownerId: null } }, { enrolledById: "a9", contact: { ownerId: "a2" } }];
    state.connections = [connection("a1", "Enroller", [SEND]), connection("a2", "Owner", [SEND])];
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(fact(r, "Who must reconnect Gmail")).toBe("Enroller, Owner");
  });

  it("a long list is shortened, and the counts stay exact", async () => {
    const names = Array.from({ length: 13 }, (_, i) => `Person ${String(i).padStart(2, "0")}`);
    state.leadsWithEnrollments = names.map((_, i) => ({ assignedAgentId: `a${i}` }));
    state.connections = names.map((n, i) => connection(`a${i}`, n, [SEND]));
    const r = await checkSequenceReplyDetection(NOW);
    expect(fact(r, "Mailboxes without the permission")).toBe("13");
    expect(fact(r, "Who must reconnect Gmail")).toMatch(/and 3 more$/);
  });

  it("everyone has the permission and the check is running: healthy", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }];
    state.connections = [connection("a1", "Connected", [SEND, METADATA])];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000);
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("HEALTHY");
    expect(fact(r, "Who must reconnect Gmail")).toBe("None");
  });

  it("a mailbox that can send but whose sign-in Google refuses for the reply check is NOT healthy: it names the person and says it will not recover by itself", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }, { assignedAgentId: "a2" }];
    state.connections = [connection("a1", "Needs Reconnect", [SEND, METADATA], { inboundError: "AUTH" }), connection("a2", "Fine", [SEND, METADATA])];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000); // the background job itself is running, so only the per-mailbox facts can show this
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(r.classification).toBe("manual_action");
    expect(r.summary).toMatch(/can still send but Google refuses the reply check.*NOT stopped automatically/);
    expect(fact(r, "Must reconnect (sign-in refused or permission withdrawn)")).toBe("Needs Reconnect");
    expect(fact(r, "Failure categories")).toBe("AUTH");
    expect(r.action).toMatch(/does not recover by itself/);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });

  it("a temporary failure category (rate limit, Google unavailable) is a warning that retries, not a reconnect request", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }];
    state.connections = [connection("a1", "Busy", [SEND, METADATA], { inboundError: "RATE" })];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000);
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(r.classification).toBeUndefined();
    expect(fact(r, "Must reconnect (sign-in refused or permission withdrawn)")).toBe("None");
    expect(fact(r, "Failure categories")).toBe("RATE");
  });

  it("a mailbox with the permission and no error, but no successful check for over 30 minutes, is not reported healthy", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }];
    state.connections = [connection("a1", "Quiet", [SEND, METADATA], { inboundCheckedAt: new Date(NOW - 45 * 60_000) })];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000);
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(r.summary).toMatch(/have not completed a reply check for over 30 minutes/);
    expect(fact(r, "Mailboxes not checked for over 30 minutes")).toBe("1");
  });

  it("a mailbox with the permission that was connected over 30 minutes ago and has NEVER completed a check is flagged; a freshly connected one is not (yet)", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }, { assignedAgentId: "a2" }];
    state.connections = [
      connection("a1", "Never Checked", [SEND, METADATA], { inboundCheckedAt: null, updatedAt: new Date(NOW - 40 * 60_000) }),
      connection("a2", "Just Connected", [SEND, METADATA], { inboundCheckedAt: null, updatedAt: new Date(NOW - 5 * 60_000) }),
    ];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000);
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(fact(r, "Mailboxes not checked for over 30 minutes")).toBe("1");
  });

  it("a sender whose Gmail was revoked, or never connected, is named and reported first: they can neither send nor detect replies", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }, { assignedAgentId: "a2" }, { assignedAgentId: "a3" }];
    state.accounts = { a3: "Never Connected" };
    state.connections = [connection("a1", "Revoked Person", [SEND, METADATA], { status: "REVOKED" }), connection("a2", "Fine", [SEND, METADATA])];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000);
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("WARNING");
    expect(r.classification).toBe("manual_action");
    expect(r.summary).toMatch(/2 person\(s\) who send sequence emails have no working Gmail connection.*cannot be sent.*replies cannot be detected/);
    expect(fact(r, "Sending mailboxes with no working Gmail connection (cannot send or detect replies)")).toBe("Never Connected, Revoked Person");
    expect(r.action).toMatch(/connects or reconnects Gmail/);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });

  it("everyone connected: the disconnected line says None", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }];
    state.connections = [connection("a1", "Fine", [SEND, METADATA])];
    markPollerStarted(NOW - 10 * 60_000);
    markSweepFinished("replies", { ok: true }, NOW - 30_000);
    const r = await checkSequenceReplyDetection(NOW);
    expect(r.state).toBe("HEALTHY");
    expect(fact(r, "Sending mailboxes with no working Gmail connection (cannot send or detect replies)")).toBe("None");
  });

  it("a revoked connection is not counted as a working sender", async () => {
    state.leadsWithEnrollments = [{ assignedAgentId: "a1" }];
    state.connections = [connection("a1", "Revoked", [SEND], { status: "REVOKED" })];
    const r = await checkSequenceReplyDetection(NOW);
    expect(fact(r, "Mailboxes without the permission")).toBe("0");
  });
});
