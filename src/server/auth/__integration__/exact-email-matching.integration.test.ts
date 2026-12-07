// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// REAL-DATABASE proof that every place which means "this e-mail address" matches only that address. A case-insensitive `equals` becomes ILIKE on PostgreSQL, where
// "_" and "%" are wildcards: the signed-in address "a_i@..." selected the account "ali@...", and a search for "%@domain" listed every address on the domain.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Every address is @example.test.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) process.env.DATABASE_URL = URL_UNDER_TEST;

const TAG = `ex-${Date.now()}`;
const CO = `co-${TAG}`;

describe.skipIf(!enabled)("exact e-mail matching - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let authorizeGoogleUser: typeof import("../google-authorization").authorizeGoogleUser;
  let duplicateContactWhere: typeof import("@/lib/contact-matching").duplicateContactWhere;
  let subscriberSearchWhere: typeof import("@/server/search/subscriber-search").subscriberSearchWhere;
  let contactSearchConditions: typeof import("@/server/search/contact-search").contactSearchConditions;
  let recordFailedSignIn: typeof import("../failed-sign-in").recordFailedSignIn;
  let recordOptOut: typeof import("@/server/email-opt-out").recordOptOut;
  let doNotEmail: typeof import("@/server/sequence-recipients").doNotEmail;
  const VICTIM = `Ali.${TAG}@example.test`;
  const LOOKALIKE = `a_i.${TAG}@example.test`;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ authorizeGoogleUser } = await import("../google-authorization"));
    ({ duplicateContactWhere } = await import("@/lib/contact-matching"));
    ({ subscriberSearchWhere } = await import("@/server/search/subscriber-search"));
    ({ contactSearchConditions } = await import("@/server/search/contact-search"));
    ({ recordFailedSignIn } = await import("../failed-sign-in"));
    ({ recordOptOut } = await import("@/server/email-opt-out"));
    ({ doNotEmail } = await import("@/server/sequence-recipients"));
    await prisma.company.create({ data: { id: CO, name: "Exact Co", signatureTemplate: "Regards" } });
    await prisma.account.create({ data: { fullName: "Victim", email: VICTIM, role: "ADMIN", status: "ACTIVE", companyId: CO } });
    await prisma.contact.create({ data: { firstName: "Ali", lastName: TAG, primaryEmail: VICTIM, companyId: CO } });
    await prisma.subscriber.create({ data: { companyId: CO, email: VICTIM } });
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.failedSignInEvent.deleteMany({ where: { verifiedEmail: { contains: TAG } } });
    await prisma.contact.deleteMany({ where: { companyId: CO } });
    await prisma.subscriber.deleteMany({ where: { companyId: CO } });
    await prisma.account.deleteMany({ where: { companyId: CO } });
    await prisma.company.delete({ where: { id: CO } });
    await prisma.$disconnect();
  });

  it.each([LOOKALIKE, `%.${TAG}@example.test`, `al%@example.test`, `___.${TAG}@example.test`])("signing in as %s selects nobody's account", async (address) => {
    expect(await authorizeGoogleUser(address)).toEqual({ ok: false, reason: "UNKNOWN_EMAIL" });
  });

  it("signing in with the right address in any letter case still works", async () => {
    expect(await authorizeGoogleUser(VICTIM.toUpperCase())).toMatchObject({ ok: true });
  });

  it("a website inquiry from a look-alike address is not matched to the customer; the real address is", async () => {
    const count = (email: string) => prisma.contact.count({ where: { companyId: CO, OR: duplicateContactWhere(undefined, email) } });
    expect(await count(LOOKALIKE)).toBe(0);
    expect(await count(VICTIM.toLowerCase())).toBe(1);
  });

  it("a complete-address search for a pattern finds nothing, even for a viewer who may not search by fragment", async () => {
    const count = (q: string) => prisma.subscriber.count({ where: { companyId: CO, ...subscriberSearchWhere(q, true) } });
    expect(await count(LOOKALIKE)).toBe(0);
    expect(await count(`%.${TAG}@example.test`)).toBe(0);
    expect(await count(VICTIM.toLowerCase())).toBe(1);
  });

  // Pairs of different mailboxes that must never be treated as one: wildcard characters, dots, plus tags, one character apart, the same domain, public
  // providers. [stored address, another person's address]. Nothing is ever e-mailed.
  const PAIRS: [string, string][] = [
    [`john.doe.${TAG}@outlook.com`, `john_doe.${TAG}@outlook.com`],
    [`jane.roe.${TAG}@gmail.com`, `jane%.${TAG}@gmail.com`],
    [`pat.${TAG}@gmail.com`, `pat+news.${TAG}@gmail.com`],
    [`a.b.${TAG}@gmail.com`, `ab.${TAG}@gmail.com`],
    [`mark.${TAG}@example.test`, `marx.${TAG}@example.test`],
    [`sara.${TAG}@example.test`, `sarah.${TAG}@example.test`],
    [`under_score.${TAG}@example.test`, `underXscore.${TAG}@example.test`],
    [`per%cent.${TAG}@example.test`, `perANYcent.${TAG}@example.test`],
  ];
  const mixed = (s: string) => [...s].map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join("");

  describe.each(PAIRS)("%s and %s are different people", (stored, other) => {
    let accountId = "";
    beforeAll(async () => {
      accountId = (await prisma.account.create({ data: { fullName: "Stored", email: stored, role: "TRAVEL_AGENT", status: "ACTIVE", companyId: CO } })).id;
      await prisma.contact.create({ data: { firstName: "Stored", lastName: TAG, primaryEmail: stored, companyId: CO, emails: { create: [{ email: stored, isPrimary: true }] } } });
      await prisma.subscriber.create({ data: { companyId: CO, email: stored } });
    });

    it("Google sign-in: the other address selects nobody; the stored one in any letter case selects exactly its own account", async () => {
      expect(await authorizeGoogleUser(other)).toEqual({ ok: false, reason: "UNKNOWN_EMAIL" });
      expect(await authorizeGoogleUser(mixed(stored))).toMatchObject({ ok: true, account: { id: accountId } });
    });

    it("website contact matching, contact search and subscriber search match only the exact address", async () => {
      const contacts = (email: string) => prisma.contact.count({ where: { companyId: CO, OR: duplicateContactWhere(undefined, email) } });
      const search = (email: string) => prisma.contact.count({ where: { companyId: CO, OR: contactSearchConditions(email, { emailRestricted: true }) } });
      const subs = (email: string) => prisma.subscriber.count({ where: { companyId: CO, ...subscriberSearchWhere(email, true) } });
      expect([await contacts(other), await search(other), await subs(other)]).toEqual([0, 0, 0]);
      expect([await contacts(mixed(stored)), await search(mixed(stored)), await subs(mixed(stored))]).toEqual([1, 1, 1]);
    });

    it("a failed sign-in by the other address is not filed under this company; by the stored address it is", async () => {
      // A distinct trusted address per pair, so the per-address cap on recorded failures never hides an event.
      const headers = new Headers({ "cf-connecting-ip": `203.0.113.${20 + PAIRS.findIndex(([s]) => s === stored)}` });
      vi.stubEnv("TRUSTED_PROXY", "cloudflare");
      await recordFailedSignIn({ method: "GOOGLE_OAUTH", reasonCode: "UNKNOWN_ACCOUNT", verifiedEmail: other, headers });
      await recordFailedSignIn({ method: "GOOGLE_OAUTH", reasonCode: "UNKNOWN_ACCOUNT", verifiedEmail: mixed(stored), headers });
      const filed = await prisma.failedSignInEvent.findMany({ where: { verifiedEmail: { in: [other.toLowerCase(), stored.toLowerCase()] } }, select: { verifiedEmail: true, companyId: true } });
      expect(filed.find((e) => e.verifiedEmail === stored.toLowerCase())?.companyId).toBe(CO);
      expect(filed.find((e) => e.verifiedEmail === other.toLowerCase())).toMatchObject({ companyId: null });
      vi.unstubAllEnvs();
    });

    it("an opt-out by the other address leaves this one subscribed; an opt-out of this one (any letter case) blocks it", async () => {
      await prisma.$transaction((tx) => recordOptOut(tx, CO, [other], "SEQUENCE_LINK"));
      expect([...(await doNotEmail(CO, [stored]))]).toEqual([]);
      expect((await prisma.subscriber.findFirstOrThrow({ where: { companyId: CO, email: stored } })).status).toBe("SUBSCRIBED");
      await prisma.$transaction((tx) => recordOptOut(tx, CO, [mixed(stored)], "SEQUENCE_LINK"));
      expect([...(await doNotEmail(CO, [mixed(stored)]))]).toEqual([stored.toLowerCase()]);
      expect(await prisma.subscriber.count({ where: { companyId: CO, email: { in: [stored], mode: "insensitive" } } })).toBe(1);
    });
  });
});
