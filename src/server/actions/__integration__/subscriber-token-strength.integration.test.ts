// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";

// Security audit L-03 (docs/SECURITY_AUDIT_2026-12-19.md): a subscriber's unsubscribe token was a cuid, which is collision-resistant but built from a timestamp, a counter
// and a short random tail, not designed to be unguessable. New tokens are UUID v4 (122 random bits). This runs against the real database so it checks what is actually
// written, whichever code path created the row. No migration is involved: the default is applied by the client, and older rows keep their token.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

const COMPANY = `tok-${Date.now()}`;
type Prisma = typeof import("@/lib/prisma").prisma;
let prisma: Prisma;

describe.skipIf(!enabled)("unsubscribe tokens are random", () => {
  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    await prisma.company.create({ data: { id: COMPANY, name: "Token Co", signatureTemplate: "Regards" } });
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.subscriber.deleteMany({ where: { companyId: COMPANY } });
    await prisma.company.deleteMany({ where: { id: COMPANY } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it("every new subscriber gets a UUID v4 token, whether created singly or in bulk, and no two are alike", async () => {
    const one = await prisma.subscriber.create({ data: { companyId: COMPANY, email: "one@example.test" }, select: { unsubscribeToken: true } });
    await prisma.subscriber.createMany({ data: Array.from({ length: 50 }, (_, i) => ({ companyId: COMPANY, email: `bulk${i}@example.test` })) });
    const all = await prisma.subscriber.findMany({ where: { companyId: COMPANY }, select: { unsubscribeToken: true } });
    expect(all).toHaveLength(51);
    expect(one.unsubscribeToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    for (const row of all) expect(row.unsubscribeToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(all.map((r) => r.unsubscribeToken)).size).toBe(51);
    // Not a function of the address or of the time of creation: neighbouring rows share no prefix.
    const prefixes = new Set(all.map((r) => r.unsubscribeToken.slice(0, 8)));
    expect(prefixes.size).toBeGreaterThan(45);
  });
});
