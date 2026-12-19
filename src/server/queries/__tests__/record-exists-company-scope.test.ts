import { describe, it, expect, vi } from "vitest";

// Security audit L-05 (docs/SECURITY_AUDIT_2026-12-19.md): the "access restricted" pages are shown when a record EXISTS but the viewer may not open it. The existence check
// ignored the company, so a user of one company who obtained another company's id was told "restricted" (it exists) instead of "not found". With the viewer's company
// passed in, a record of another company now counts as not existing. Without it (the older call shape) nothing changes.

const rows = {
  contact: { id: "c-home", companyId: "home" },
  lead: { id: "l-home", contact: { companyId: "home" } },
  quote: { id: "q-home", contact: { companyId: "home" } },
  booking: { id: "b-home", contact: { companyId: "home" } },
} as const;

vi.mock("@/lib/prisma", () => {
  const find = (key: keyof typeof rows) => vi.fn(async ({ where: { id } }: { where: { id: string } }) => (id === rows[key].id ? rows[key] : null));
  return { prisma: { contact: { findUnique: find("contact") }, lead: { findUnique: find("lead") }, quote: { findUnique: find("quote") }, booking: { findUnique: find("booking") } } };
});

describe("the four *RecordExists helpers respect the company boundary", () => {
  it.each([
    ["contactRecordExists", "../contacts", "c-home"],
    ["leadRecordExists", "../leads", "l-home"],
    ["quoteRecordExists", "../quotes", "q-home"],
    ["bookingRecordExists", "../bookings", "b-home"],
  ] as const)("%s: true in its own company, false for another company's record, false for an unknown id", async (name, module, id) => {
    const mod = (await import(module)) as Record<string, (id: string, companyId?: string) => Promise<boolean>>;
    const exists = mod[name];
    expect(await exists(id, "home")).toBe(true);
    expect(await exists(id, "other")).toBe(false);
    expect(await exists("no-such-id", "home")).toBe(false);
    // The older call shape (no company) is unchanged.
    expect(await exists(id)).toBe(true);
  });

  it("every page that shows 'access restricted' passes the viewer's company", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    for (const [dir, fn] of [["bookings", "bookingRecordExists"], ["contacts", "contactRecordExists"], ["leads", "leadRecordExists"], ["quotes", "quoteRecordExists"]]) {
      const page = readFileSync(path.resolve(__dirname, "..", "..", "..", "app", "(crm)", dir, "[id]", "page.tsx"), "utf-8");
      expect(page, dir).toMatch(new RegExp(`${fn}\\(id, (currentAccount|viewer)\\?\\.companyId\\)`));
    }
  });
});
