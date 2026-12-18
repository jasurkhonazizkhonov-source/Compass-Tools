import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The System Health row that says who marketing e-mail can reach. Counts only; Prisma is stubbed.
const state = { rows: [] as Array<{ consentBasis: string; _count: { _all: number } }> };
vi.mock("@/lib/prisma", () => ({ prisma: { subscriber: { groupBy: vi.fn(async () => state.rows) } } }));

import { checkMarketingConsent } from "../health-checks";

const rows = (o: Record<string, number>) => Object.entries(o).map(([consentBasis, n]) => ({ consentBasis, _count: { _all: n } }));
const fact = (r: Awaited<ReturnType<typeof checkMarketingConsent>>, starts: string) => r.facts?.find((f) => f.label.startsWith(starts))?.value;

beforeEach(() => vi.stubEnv("MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS", ""));
afterEach(() => vi.unstubAllEnvs());

describe("checkMarketingConsent", () => {
  it("is healthy and says so when every active subscriber has a basis marketing e-mail may use", async () => {
    state.rows = rows({ CUSTOMER_OPT_IN: 5, STAFF_ATTESTED: 2 });
    const r = await checkMarketingConsent();
    expect(r.state).toBe("HEALTHY");
    expect(r.summary).toMatch(/Every active subscriber/);
  });

  it("by default reports typed and older records as left out (informational), with counts only and what to do", async () => {
    state.rows = rows({ CUSTOMER_OPT_IN: 5, STAFF_ENTERED: 3, LEGACY_UNVERIFIED: 4 });
    const r = await checkMarketingConsent();
    expect(r.state).toBe("HEALTHY");
    expect(r.classification).toBe("informational");
    expect(r.summary).toContain("7 active subscriber(s) are not sent marketing e-mail");
    expect(r.summary).toContain("Nobody was unsubscribed");
    expect(fact(r, "Active, older record")).toBe("4 (not sent to)");
    expect(r.action).toMatch(/agreed/);
    expect(JSON.stringify(r)).not.toContain("@");
  });

  it("warns, as a manual action, when the business has chosen to keep sending to older records with no recorded origin", async () => {
    vi.stubEnv("MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS", "false");
    state.rows = rows({ LEGACY_UNVERIFIED: 4 });
    const r = await checkMarketingConsent();
    expect(r.state).toBe("WARNING");
    expect(r.classification).toBe("manual_action");
    expect(fact(r, "Active, older record")).toBe("4 (STILL sent to)");
  });

  it("with the choice made but nothing older to send to, there is nothing to warn about", async () => {
    vi.stubEnv("MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS", "false");
    state.rows = rows({ CUSTOMER_OPT_IN: 1 });
    expect((await checkMarketingConsent()).state).toBe("HEALTHY");
  });
});
