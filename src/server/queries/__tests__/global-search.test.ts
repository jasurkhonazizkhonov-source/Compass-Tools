import { describe, it, expect, vi, beforeEach } from "vitest";

// Pass 34 — real bug found and fixed: globalSearch() previously ran with
// NO visibility scoping at all (no company filter, no ownerId/
// assignedAgentId restriction) — unlike every other list/detail query in
// this codebase, which merges one of visibility.ts's *VisibilityWhere
// helpers into its own query. This suite proves the fix end to end: a
// restricted (non-canViewAllRecords) viewer's search never surfaces a
// record outside their own scope — a different agent's contact/lead/quote
// in the SAME company, or ANY record in a DIFFERENT company — while a
// company-wide viewer (Admin/Manager) still finds every match within their
// own company, and never crosses into another company's data either.

type FakeContact = {
  id: string;
  companyId: string;
  ownerId: string | null;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  primaryEmail: string | null;
  primaryPhone: string | null;
  emails?: Array<{ email: string }>;
  phones?: Array<{ number: string }>;
};
type FakeLead = { id: string; contactId: string; assignedAgentId: string | null };
type FakeQuote = { id: string; contactId: string; leadId: string | null; agentId: string | null; quoteNumber: string };
type FakeBooking = { id: string; contactId: string; quoteId: string | null; bookingReference: string; pnr: string | null };
type FakeAccount = { id: string; role: string; companyId: string };

let currentActor: FakeAccount | null;
let contacts: FakeContact[];
let leads: FakeLead[];
let quotes: FakeQuote[];
let bookings: FakeBooking[];

vi.mock("@/lib/dev-session", () => ({
  getCurrentAccount: vi.fn(async () => currentActor),
}));

// Minimal-but-faithful matcher for the finite set of shapes visibility.ts's
// helpers actually produce, plus the plain `contains`/`OR` text-search
// fragments global-search.ts builds — enough to prove real filtering
// behavior end to end, not just that a where-clause object was constructed.
function textMatch(haystack: string | null | undefined, needle: string): boolean {
  return !!haystack && haystack.toLowerCase().includes(needle.toLowerCase());
}

// General evaluator of the Contact filter the shared search builds (server/search/contact-search.ts): AND / OR, string contains / equals (insensitive) and
// `some` on the emails / phones relations. The visibility filters keep their own finite shapes below.
type StrFilter = { contains?: string; equals?: string; in?: string[]; mode?: string };
function strFilter(value: string | null | undefined, f: StrFilter): boolean {
  if (!value) return false;
  const a = value.toLowerCase();
  if (f.contains !== undefined) return a.includes(f.contains.toLowerCase());
  if (f.equals !== undefined) return a === f.equals.toLowerCase();
  if (f.in !== undefined) return f.in.some((x) => x.toLowerCase() === a);
  throw new Error("unsupported string filter");
}
function matchContact(c: FakeContact, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, val]) => {
    if (key === "AND") return (val as Record<string, unknown>[]).every((w) => matchContact(c, w));
    if (key === "OR") return (val as Record<string, unknown>[]).some((w) => matchContact(c, w));
    if (key === "emails") return (c.emails ?? []).some((e) => strFilter(e.email, (val as { some: { email: StrFilter } }).some.email));
    if (key === "phones") return (c.phones ?? []).some((n) => strFilter(n.number, (val as { some: { number: StrFilter } }).some.number));
    return strFilter((c as unknown as Record<string, string | null | undefined>)[key], val as StrFilter);
  });
}

// visibility.ts's NOTHING_VISIBLE sentinel for a missing/null viewer —
// `{ id: "__no_viewer__" }` — never matches any real row's shape below.
function isNothingVisible(vis: Record<string, unknown>): boolean {
  return vis.id === "__no_viewer__";
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    contact: {
      findMany: vi.fn(async ({ where }: { where: { AND: [Record<string, unknown>, { OR: Record<string, unknown>[] }] } }) => {
        const [vis, textOr] = where.AND;
        return contacts.filter((c) => {
          const visOk = isNothingVisible(vis) ? false : "companyId" in vis ? c.companyId === vis.companyId : c.ownerId === (vis as { ownerId: string }).ownerId;
          if (!visOk) return false;
          return textOr.OR.some((cond) => matchContact(c, cond));
        }).slice(0, 5).map((c) => ({ ...c }));
      }),
    },
    lead: {
      findMany: vi.fn(async ({ where }: { where: { AND: [Record<string, unknown>, { OR: Record<string, unknown>[] }] } }) => {
        const [vis, textOr] = where.AND;
        return leads.filter((l) => {
          const contact = contacts.find((c) => c.id === l.contactId)!;
          const visOk = isNothingVisible(vis) ? false : "contact" in vis ? contact.companyId === (vis as { contact: { companyId: string } }).contact.companyId : l.assignedAgentId === (vis as { assignedAgentId: string }).assignedAgentId;
          if (!visOk) return false;
          return textOr.OR.some((cond) => ("contact" in cond ? matchContact(contact, cond.contact as Record<string, unknown>) : false));
        }).slice(0, 5).map((l) => ({ ...l, contact: contacts.find((c) => c.id === l.contactId), departureAirport: null, arrivalAirport: null }));
      }),
    },
    quote: {
      findMany: vi.fn(async ({ where }: { where: { AND: [Record<string, unknown>, { OR: Record<string, unknown>[] }] } }) => {
        const [vis, textOr] = where.AND;
        return quotes.filter((q) => {
          const contact = contacts.find((c) => c.id === q.contactId)!;
          const lead = leads.find((l) => l.id === q.leadId);
          let visOk: boolean;
          if (isNothingVisible(vis)) visOk = false;
          else if ("contact" in vis) visOk = contact.companyId === (vis as { contact: { companyId: string } }).contact.companyId;
          else {
            const or = (vis as { OR: Record<string, unknown>[] }).OR;
            visOk = or.some((cond) => {
              if ("agentId" in cond) return q.agentId === (cond as { agentId: string }).agentId;
              if ("lead" in cond) return lead?.assignedAgentId === (cond as { lead: { assignedAgentId: string } }).lead.assignedAgentId;
              if ("contact" in cond) return contact.ownerId === (cond as { contact: { ownerId: string } }).contact.ownerId;
              return false;
            });
          }
          if (!visOk) return false;
          return textOr.OR.some((cond) => {
            if ("quoteNumber" in cond) return textMatch(q.quoteNumber, (cond.quoteNumber as { contains: string }).contains);
            if ("contact" in cond) return matchContact(contact, cond.contact as Record<string, unknown>);
            return false;
          });
        }).slice(0, 5).map((q) => ({ ...q, contact: contacts.find((c) => c.id === q.contactId) }));
      }),
    },
    booking: {
      findMany: vi.fn(async ({ where }: { where: { AND: [Record<string, unknown>, { OR: Record<string, unknown>[] }] } }) => {
        const [vis, textOr] = where.AND;
        return bookings.filter((b) => {
          const contact = contacts.find((c) => c.id === b.contactId)!;
          const quote = quotes.find((q) => q.id === b.quoteId);
          const lead = quote ? leads.find((l) => l.id === quote.leadId) : undefined;
          let visOk: boolean;
          if (isNothingVisible(vis)) visOk = false;
          else if ("contact" in vis) visOk = contact.companyId === (vis as { contact: { companyId: string } }).contact.companyId;
          else {
            const or = (vis as { OR: Record<string, unknown>[] }).OR;
            visOk = or.some((cond) => {
              if ("quote" in cond) return quote?.agentId === (cond as { quote: { agentId: string } }).quote.agentId;
              if ("lead" in cond) return lead?.assignedAgentId === (cond as { lead: { assignedAgentId: string } }).lead.assignedAgentId;
              if ("contact" in cond) return contact.ownerId === (cond as { contact: { ownerId: string } }).contact.ownerId;
              return false;
            });
          }
          if (!visOk) return false;
          return textOr.OR.some((cond) => {
            if ("bookingReference" in cond) return textMatch(b.bookingReference, (cond.bookingReference as { contains: string }).contains);
            if ("pnr" in cond) return textMatch(b.pnr, (cond.pnr as { contains: string }).contains);
            if ("contact" in cond) return matchContact(contact, cond.contact as Record<string, unknown>);
            return false;
          });
        }).slice(0, 5).map((b) => ({ ...b, contact: contacts.find((c) => c.id === b.contactId) }));
      }),
    },
  },
}));

beforeEach(() => {
  contacts = [
    { id: "contact-a", companyId: "company-1", ownerId: "agent-a", firstName: "Alice", lastName: "Anderson", primaryEmail: "alice@example.com", primaryPhone: null },
    { id: "contact-b", companyId: "company-1", ownerId: "agent-b", firstName: "Bob", lastName: "Baker", primaryEmail: "bob@example.com", primaryPhone: null },
    { id: "contact-x", companyId: "company-2", ownerId: "agent-x", firstName: "Xander", lastName: "Xin", primaryEmail: "xander@example.com", primaryPhone: null },
  ];
  leads = [
    { id: "lead-a", contactId: "contact-a", assignedAgentId: "agent-a" },
    { id: "lead-b", contactId: "contact-b", assignedAgentId: "agent-b" },
  ];
  quotes = [
    { id: "quote-a", contactId: "contact-a", leadId: "lead-a", agentId: "agent-a", quoteNumber: "Q-AAA" },
    { id: "quote-b", contactId: "contact-b", leadId: "lead-b", agentId: "agent-b", quoteNumber: "Q-BBB" },
  ];
  bookings = [
    { id: "booking-b", contactId: "contact-b", quoteId: "quote-b", bookingReference: "REF-BBB", pnr: null },
  ];
  currentActor = { id: "agent-a", role: "TRAVEL_AGENT", companyId: "company-1" };
  vi.clearAllMocks();
});

describe("globalSearch — visibility scoping (Pass 34 fix)", () => {
  it("a restricted agent's search never returns another agent's contact in the SAME company", async () => {
    const { globalSearch } = await import("../global-search");
    const result = await globalSearch("Baker");
    expect(result.contacts).toHaveLength(0);
  });

  it("a restricted agent's search never returns another agent's lead/quote/booking in the SAME company", async () => {
    const { globalSearch } = await import("../global-search");
    const result = await globalSearch("Bob");
    expect(result.leads).toHaveLength(0);
    expect(result.quotes).toHaveLength(0);
    expect(result.bookings).toHaveLength(0);
  });

  it("a restricted agent's search still finds their OWN contact/lead/quote", async () => {
    const { globalSearch } = await import("../global-search");
    const result = await globalSearch("Alice");
    expect(result.contacts.map((c) => c.id)).toEqual(["contact-a"]);
    expect(result.leads.map((l) => l.id)).toEqual(["lead-a"]);
    expect(result.quotes.map((q) => q.id)).toEqual(["quote-a"]);
  });

  it("no viewer at all (unauthenticated) returns nothing rather than everything", async () => {
    currentActor = null;
    const { globalSearch } = await import("../global-search");
    const result = await globalSearch("Alice");
    expect(result).toEqual({ contacts: [], leads: [], quotes: [], bookings: [] });
  });

  it("a company-wide viewer (Admin) sees every match within their own company", async () => {
    currentActor = { id: "admin-1", role: "ADMIN", companyId: "company-1" };
    const { globalSearch } = await import("../global-search");
    const result = await globalSearch("Baker");
    expect(result.contacts.map((c) => c.id)).toEqual(["contact-b"]);
    const bookingResult = await globalSearch("REF-BBB");
    expect(bookingResult.bookings.map((b) => b.id)).toEqual(["booking-b"]);
  });

  it("a company-wide viewer (Admin) NEVER sees a match belonging to a different company", async () => {
    currentActor = { id: "admin-1", role: "ADMIN", companyId: "company-1" };
    const { globalSearch } = await import("../global-search");
    const result = await globalSearch("Xander");
    expect(result.contacts).toHaveLength(0);
  });
});

describe("globalSearch - which kinds of record each role may find", () => {
  it("a Ticketing Agent finds quotes and bookings, never leads or contacts (the roles that are barred from those pages)", async () => {
    currentActor = { id: "ticketing-1", role: "TICKETING_AGENT", companyId: "company-1" };
    const { globalSearch } = await import("../global-search");
    const r = await globalSearch("Baker");
    expect(r.contacts).toEqual([]);
    expect(r.leads).toEqual([]);
    expect(r.quotes.map((q) => q.id)).toEqual(["quote-b"]);
    expect((await globalSearch("REF-BBB")).bookings.map((b) => b.id)).toEqual(["booking-b"]);
  });

  it("a Travel Agent has no Bookings area, so no booking is ever returned to them, even their own", async () => {
    currentActor = { id: "agent-b", role: "TRAVEL_AGENT", companyId: "company-1" };
    const { globalSearch } = await import("../global-search");
    expect((await globalSearch("REF-BBB")).bookings).toEqual([]);
    expect((await globalSearch("Baker")).contacts.map((c) => c.id)).toEqual(["contact-b"]);
  });

  it("a Flight Expert finds quotes and bookings but not leads or contacts; a Marketing Agent finds nothing", async () => {
    const { globalSearch } = await import("../global-search");
    currentActor = { id: "fe-1", role: "FLIGHT_EXPERT", companyId: "company-1" };
    const fe = await globalSearch("Baker");
    expect([fe.contacts.length, fe.leads.length, fe.quotes.length]).toEqual([0, 0, 1]);
    currentActor = { id: "mk-1", role: "MARKETING_AGENT", companyId: "company-1" };
    expect(await globalSearch("Baker")).toEqual({ contacts: [], leads: [], quotes: [], bookings: [] });
  });

  it("leads are found by the contact's email and phone as well as name (what the search box says it searches)", async () => {
    currentActor = { id: "admin-1", role: "ADMIN", companyId: "company-1" };
    contacts[0].primaryPhone = "+14155550123";
    const { globalSearch } = await import("../global-search");
    expect((await globalSearch("alice@example")).leads.map((l) => l.id)).toEqual(["lead-a"]);
    expect((await globalSearch("4155550123")).leads.map((l) => l.id)).toEqual(["lead-a"]);
  });

  it("the Admin's booking search is company-scoped: another company's booking reference finds nothing", async () => {
    bookings.push({ id: "booking-x", contactId: "contact-x", quoteId: null, bookingReference: "REF-XXX", pnr: null });
    currentActor = { id: "admin-1", role: "ADMIN", companyId: "company-1" };
    const { globalSearch } = await import("../global-search");
    expect((await globalSearch("REF-XXX")).bookings).toEqual([]);
  });
});

describe("globalSearch - finding a customer by the complete email address, phone and full name without revealing the address", () => {
  beforeEach(() => {
    contacts[0].primaryPhone = "+14155550123";
    contacts[0].emails = [{ email: "alice@example.com" }, { email: "alice.work@corp.test" }];
    currentActor = { id: "agent-a", role: "TRAVEL_AGENT", companyId: "company-1" }; // a restricted viewer: masked addresses, 5 reveals a day
  });

  it("a restricted agent finds their own customer by the COMPLETE address - and sees it masked", async () => {
    const { globalSearch } = await import("../global-search");
    const r = await globalSearch("  ALICE@Example.com ");
    expect(r.contacts.map((c) => c.id)).toEqual(["contact-a"]);
    expect(r.leads.map((l) => l.id)).toEqual(["lead-a"]);
    expect(r.quotes.map((q) => q.id)).toEqual(["quote-a"]);
    const shown = JSON.stringify(r);
    expect(shown).not.toContain("alice@example.com"); // the result never carries the address the searcher typed
    expect(r.contacts[0].sublabel).toMatch(/\*\*\*/);
  });

  it("... also by a secondary address", async () => {
    const { globalSearch } = await import("../global-search");
    expect((await globalSearch("alice.work@corp.test")).contacts.map((c) => c.id)).toEqual(["contact-a"]);
  });

  it("a fragment of the address finds nothing for a restricted agent (no oracle), but still works for an Administrator", async () => {
    const { globalSearch } = await import("../global-search");
    expect((await globalSearch("alice@exam")).contacts).toEqual([]);
    expect((await globalSearch("example.com")).contacts).toEqual([]);
    currentActor = { id: "admin-1", role: "ADMIN", companyId: "company-1" };
    expect((await globalSearch("alice@exam")).contacts.map((c) => c.id)).toEqual(["contact-a"]);
  });

  it("the complete address of someone ELSE's customer finds nothing: visibility is still applied first (a search is not a way around it)", async () => {
    const { globalSearch } = await import("../global-search");
    const r = await globalSearch("bob@example.com");
    expect(r).toEqual({ contacts: [], leads: [], quotes: [], bookings: [] });
  });

  it("an address of another company is never found, even by an Administrator", async () => {
    currentActor = { id: "admin-1", role: "ADMIN", companyId: "company-1" };
    const { globalSearch } = await import("../global-search");
    expect((await globalSearch("xander@example.com")).contacts).toEqual([]);
  });

  it("phone numbers are found by their digits however they are typed", async () => {
    const { globalSearch } = await import("../global-search");
    for (const text of ["(415) 555-0123", "+1 415 555 0123", "415.555.0123"]) expect((await globalSearch(text)).contacts.map((c) => c.id), text).toEqual(["contact-a"]);
  });

  it("first name, last name, full name and partial name all find the customer", async () => {
    const { globalSearch } = await import("../global-search");
    for (const text of ["Alice", "Anderson", "Alice Anderson", "anderson alice", "Alic And"]) expect((await globalSearch(text)).contacts.map((c) => c.id), text).toEqual(["contact-a"]);
  });
});
