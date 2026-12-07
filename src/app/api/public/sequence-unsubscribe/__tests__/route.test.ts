import { describe, it, expect, vi, beforeEach } from "vitest";

// The unsubscribe link of automated sequence emails: opening it (GET) must change nothing - mail scanners and link previews open links on their own - and only the
// confirmation page's own POST stops the emails.

type FakeEnrollment = { id: string; leadId: string | null; contactId: string; status: "ACTIVE" | "UNSUBSCRIBED" | "COMPLETED" | "FAILED" | "REPLIED"; stopReason?: string; recipientEmail?: string | null };
let enrollments: Map<string, FakeEnrollment>;
let writes: number;
// The permanent do-not-email list this route writes to (the real database behaviour is proven in actions/__integration__/record-protection.integration.test.ts).
let optedOut: Set<string>;

type Where = { leadId: string | null; contactId?: string; status: { in: string[] } };
const matching = (where: Where) =>
  [...enrollments.values()].filter((e) => e.leadId === where.leadId && (where.contactId === undefined || e.contactId === where.contactId) && where.status.in.includes(e.status));

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    subscriber: {
      findMany: vi.fn(async ({ where }: { where: { email: { in: string[] } } }) => where.email.in.filter((e) => optedOut.has(e)).map((email) => ({ email }))),
      updateMany: vi.fn(async () => ({ count: 0 })),
      count: vi.fn(async ({ where }: { where: { email: { in: string[] } } }) => (optedOut.has(where.email.in[0]) ? 1 : 0)),
      createMany: vi.fn(async ({ data }: { data: Array<{ email: string }> }) => {
        for (const d of data) optedOut.add(d.email);
        writes += data.length;
        return { count: data.length };
      }),
    },
    sequenceEnrollment: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const e = enrollments.get(where.id);
        return e ? { ...e, recipientEmail: e.recipientEmail ?? null, contact: { primaryEmail: `${e.contactId}@example.test`, companyId: "co" } } : null;
      }),
      count: vi.fn(async ({ where }: { where: Where }) => matching(where).length),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: { status: "UNSUBSCRIBED"; stopReason: string } }) => {
        const rows = matching(where);
        for (const e of rows) Object.assign(e, { status: data.status, stopReason: data.stopReason });
        writes += rows.length;
        return { count: rows.length };
      }),
    },
  };
  return { prisma };
});

const URL_BASE = "https://example.com/api/public/sequence-unsubscribe";
const get = async (query: string) => (await import("../route")).GET(new Request(`${URL_BASE}${query}`));
const post = async (fields: Record<string, string>, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  (await import("../route")).POST(new Request(URL_BASE, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() }));
const statuses = () => Object.fromEntries([...enrollments.values()].map((e) => [e.id, e.status]));

beforeEach(() => {
  writes = 0;
  optedOut = new Set();
  enrollments = new Map(
    (
      [
        { id: "enr-1", leadId: "lead-1", contactId: "c1", status: "ACTIVE" },
        { id: "enr-2", leadId: "lead-1", contactId: "c1", status: "ACTIVE" },
        { id: "enr-failed", leadId: "lead-1", contactId: "c1", status: "FAILED" },
        { id: "enr-done", leadId: "lead-1", contactId: "c1", status: "COMPLETED" },
        { id: "enr-other", leadId: "lead-2", contactId: "c2", status: "ACTIVE" },
        { id: "enr-contact", leadId: null, contactId: "c3", status: "ACTIVE" },
        { id: "enr-contact-other", leadId: null, contactId: "c4", status: "ACTIVE" },
      ] as FakeEnrollment[]
    ).map((e) => [e.id, e]),
  );
});

describe("GET - only ever shows a page", () => {
  it("asks for confirmation and changes nothing, however often it is opened", async () => {
    const before = statuses();
    for (let i = 0; i < 3; i++) {
      const res = await get("?enrollment=enr-1");
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toContain('method="post" action="/api/public/sequence-unsubscribe"');
      expect(html).toContain('name="enrollment" value="enr-1"');
      expect(html).toContain("Nothing changes until you confirm");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
    expect([statuses(), writes]).toEqual([before, 0]);
  });

  it("answers a missing, unknown or oversized value without echoing it and without writing", async () => {
    expect((await get("")).status).toBe(400);
    const unknown = await get("?enrollment=does-not-exist");
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).not.toContain("does-not-exist");
    expect((await get(`?enrollment=${"x".repeat(500)}`)).status).toBe(404);
    expect(writes).toBe(0);
  });

  it("treats a null byte as an unknown link, without asking the database", async () => {
    expect((await get("?enrollment=enr-1%00")).status).toBe(404);
    expect((await post({ enrollment: "enr-1\u0000" })).status).toBe(404);
    expect(writes).toBe(0);
  });

  it("says the emails are already stopped when nothing is left to stop", async () => {
    await post({ enrollment: "enr-1" });
    const res = await get("?enrollment=enr-1");
    expect(await res.text()).toContain("already been stopped");
  });

  it("the link of a finished sequence still offers to unsubscribe while the address is not yet recorded", async () => {
    enrollments.delete("enr-1");
    enrollments.delete("enr-2");
    enrollments.delete("enr-failed");
    expect(await (await get("?enrollment=enr-done")).text()).toContain("Nothing changes until you confirm");
    expect(writes).toBe(0);
    expect(await (await post({ enrollment: "enr-done" })).text()).toContain("will no longer receive");
    expect([...optedOut]).toEqual(["c1@example.test"]);
  });
});

describe("POST - the confirmation", () => {
  it("stops every running or failed enrollment of that lead, and no other lead's", async () => {
    const res = await post({ enrollment: "enr-1" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("will no longer receive these automated emails");
    expect(statuses()).toMatchObject({ "enr-1": "UNSUBSCRIBED", "enr-2": "UNSUBSCRIBED", "enr-failed": "UNSUBSCRIBED", "enr-done": "COMPLETED", "enr-other": "ACTIVE", "enr-contact": "ACTIVE" });
    expect(enrollments.get("enr-1")!.stopReason).toBe("CUSTOMER_UNSUBSCRIBED");
    expect([...optedOut]).toEqual(["c1@example.test"]); // the address, recorded permanently
  });

  it("records every address the sequence was writing to", async () => {
    enrollments.get("enr-1")!.recipientEmail = "First@Example.test, second@example.test";
    await post({ enrollment: "enr-1" });
    expect([...optedOut].sort()).toEqual(["first@example.test", "second@example.test"]);
  });

  it("a contact-only enrollment stops that contact's contact-only enrollments only", async () => {
    await post({ enrollment: "enr-contact" });
    expect(statuses()).toMatchObject({ "enr-contact": "UNSUBSCRIBED", "enr-contact-other": "ACTIVE", "enr-1": "ACTIVE" });
  });

  it("is idempotent: a second submit says it is already done and writes nothing more", async () => {
    await post({ enrollment: "enr-1" });
    const after = writes;
    const res = await post({ enrollment: "enr-1" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("already been stopped");
    expect(writes).toBe(after);
  });

  it("works from a browser that sends no Fetch-Metadata and no Origin", async () => {
    await post({ enrollment: "enr-1" }, {});
    expect(enrollments.get("enr-1")!.status).toBe("UNSUBSCRIBED");
  });

  it("works from an older browser that posts our no-referrer page with Origin: null", async () => {
    await post({ enrollment: "enr-1" }, { origin: "null" });
    expect(enrollments.get("enr-1")!.status).toBe("UNSUBSCRIBED");
  });

  it.each([
    ["another site (Fetch-Metadata, Origin: null)", { "sec-fetch-site": "cross-site", origin: "null" }],
    ["another site (Fetch-Metadata)", { "sec-fetch-site": "cross-site" }],
    ["another site (Origin)", { origin: "https://evil.example" }],
  ])("refuses a form posted from %s", async (_label, headers) => {
    const res = await post({ enrollment: "enr-1" }, headers as Record<string, string>);
    expect(res.status).toBe(500);
    expect(writes).toBe(0);
  });

  it("refuses a missing or unknown value without writing", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ enrollment: "does-not-exist" })).status).toBe(404);
    expect((await post({ enrollment: "x".repeat(500) })).status).toBe(404);
    expect(writes).toBe(0);
  });
});
