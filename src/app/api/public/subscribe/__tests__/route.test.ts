import { describe, it, expect, vi, beforeEach } from "vitest";

// Real bug found and fixed: same class as contact-inquiry's own route —
// this route's database write path (subscriber lookup + upsert) was
// unguarded, unlike its sibling lead-capture route. These tests prove the
// happy path (a new subscriber; a repeat sign-up changes nothing) behaves, and
// that a database failure now returns a safe, structured error instead of
// throwing uncaught out of the Route Handler.

let companies: Map<string, { id: string }>;
let subscribers: Map<string, { id: string; status: string }>;
let audits: Array<{ action: string; entityId: string; metadata: Record<string, unknown> }>;
let findUniqueShouldThrow: boolean;
let upsertShouldThrow: boolean;

const notifyNewSubscriber = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/server/admin-notifications", () => ({
  notifyNewSubscriber: (...args: unknown[]) => notifyNewSubscriber(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (writes: Promise<unknown>[]) => Promise.all(writes)),
    auditLog: {
      create: vi.fn(async ({ data }: { data: { action: string; entityId: string; metadata: Record<string, unknown> } }) => audits.push(data)),
    },
    company: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => companies.get(where.id) ?? null),
    },
    subscriber: {
      // The existence check: any letter case.
      findMany: vi.fn(async ({ where }: { where: { companyId: string; email: { in: string[] } } }) => {
        if (findUniqueShouldThrow) throw new Error("connection terminated");
        const key = `${where.companyId}|${where.email.in[0]}`.toLowerCase();
        return [...subscribers.entries()].filter(([k]) => k.toLowerCase() === key).map(([, v]) => ({ ...v, unsubscribedAt: v.status === "UNSUBSCRIBED" ? new Date("2026-01-01T00:00:00Z") : null, unsubscribeSource: "EMAIL_LINK", unsubscribeReasonCategory: null }));
      }),
      updateMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
        if (upsertShouldThrow) throw new Error("connection terminated");
        let count = 0;
        for (const row of subscribers.values()) {
          if (!where.id.in.includes(row.id) || row.status === "SUPPRESSED") continue;
          row.status = "SUBSCRIBED";
          count++;
        }
        return { count };
      }),
      createMany: vi.fn(async ({ data }: { data: { companyId: string; email: string }[] }) => {
        if (upsertShouldThrow) throw new Error("connection terminated");
        const key = `${data[0].companyId}|${data[0].email}`;
        if (subscribers.has(key)) return { count: 0 };
        subscribers.set(key, { id: `sub-${subscribers.size + 1}`, status: "SUBSCRIBED" });
        return { count: 1 };
      }),
    },
  },
}));

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/public/subscribe", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

const BASE_BODY = { companyId: "company-1", email: "jane@example.com" };

beforeEach(() => {
  companies = new Map([["company-1", { id: "company-1" }]]);
  subscribers = new Map();
  audits = [];
  findUniqueShouldThrow = false;
  upsertShouldThrow = false;
  vi.clearAllMocks();
});

describe("POST /api/public/subscribe", () => {
  it("subscribes a new email and notifies (unchanged behavior)", async () => {
    const { POST } = await import("../route");
    const res = await POST(makeRequest(BASE_BODY));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(subscribers.has("company-1|jane@example.com")).toBe(true);
    expect(notifyNewSubscriber).toHaveBeenCalledWith("company-1", "jane@example.com");
  });

  // 21 Dec 2026 (owner's rule): signing up again never changes a stored subscriber - the earlier tests expected an unsubscribed address to be re-subscribed by this form.
  it("an address that is already subscribed is reported as already registered, with nothing written and no second notification", async () => {
    subscribers.set("company-1|Jane@Example.com", { id: "sub-1", status: "SUBSCRIBED" });
    const { POST } = await import("../route");
    const res = await POST(makeRequest({ ...BASE_BODY, email: "  JANE@example.com " }));
    expect(await res.json()).toEqual({ ok: true, alreadyRegistered: true });
    expect(subscribers.size).toBe(1);
    expect(audits).toEqual([]);
    expect(notifyNewSubscriber).not.toHaveBeenCalled();
  });

  it.each(["UNSUBSCRIBED", "SUPPRESSED"])("never re-activates a %s address, answers exactly as for a new one, and records the attempt", async (status) => {
    subscribers.set("company-1|jane@example.com", { id: "sub-1", status });
    const { POST } = await import("../route");
    const res = await POST(makeRequest(BASE_BODY));
    expect(await res.json()).toEqual({ ok: true });
    expect(subscribers.get("company-1|jane@example.com")!.status).toBe(status);
    expect(audits).toEqual([expect.objectContaining({ action: "SUBSCRIBER_RESUBSCRIBE_BLOCKED", entityId: "sub-1", metadata: { reason: status, formSource: null } })]);
    expect(notifyNewSubscriber).not.toHaveBeenCalled();
  });

  it("a database failure during the existence check returns a clean, structured error instead of throwing", async () => {
    findUniqueShouldThrow = true;
    const { POST } = await import("../route");
    const res = await POST(makeRequest(BASE_BODY));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.ok).toBe(false);
    expect(typeof json.error).toBe("string");
    expect(notifyNewSubscriber).not.toHaveBeenCalled();
  });

  it("a database failure during the insert returns a clean, structured error instead of throwing", async () => {
    upsertShouldThrow = true;
    const { POST } = await import("../route");
    const res = await POST(makeRequest(BASE_BODY));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.ok).toBe(false);
    expect(notifyNewSubscriber).not.toHaveBeenCalled();
  });
});
