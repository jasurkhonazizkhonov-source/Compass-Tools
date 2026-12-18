// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// REAL-DATABASE authorization matrix: well-formed requests, sent straight to the Server Actions by somebody who may not touch the record.
//   Agent    - a Travel Agent of the same company, aiming at a colleague's records;
//   Outsider - an Administrator of ANOTHER company holding every permission, aiming at this company's records.
//   Anonymous - nobody signed in at all: a Server Action is a network endpoint and must not rely on the page that normally calls it.
// For all three the rule is absolute: the colleague's records stay exactly as they were, nothing of theirs comes back, and no email leaves. A refusal must be an
// authorization answer - a validation or programming error would mean the request never reached the check, so it fails the test too.
// Roles that legitimately work across the company (a Manager of another team, Ticketing, Flight Expert, Marketing) get the same requests, and the exact list of
// requests that take effect for each is asserted below: widening or narrowing any of them has to be a deliberate change to that list.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied (it needs the airport reference rows).

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
const uploads = mkdtempSync(path.join(tmpdir(), "authz-uploads-"));
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.UPLOAD_STORAGE_DIR = uploads;
}

type Actor = Record<string, unknown> & { id: string; role: string; companyId: string };
let currentActor: Actor | null = null;
const outbound = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor), DEV_ACCOUNT_COOKIE: "compass_dev_account" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }) }));
vi.mock("@/server/email/service", () => ({ sendEmail: vi.fn(async (args: unknown) => (outbound.push(args), { ok: true, messageId: "test" })) }));
vi.mock("@/server/email/gmail-send", () => ({
  checkGmailSendReadiness: vi.fn(async () => ({ ready: true, verified: true })),
  sendViaGmail: vi.fn(async (args: unknown) => (outbound.push(args), { ok: true, messageId: "test" })),
}));
vi.mock("@/server/queries/gmail-connection", () => ({ getGmailConnectionState: vi.fn(async () => "CONNECTED") }));

const TAG = `authz${Date.now()}`;
const HOME = `home-${TAG}`; // its own company, so company-wide actions never reach another test's rows
const OTHER = `other-${TAG}`;
const SECRET = `SECRET-${TAG}`;
const SECRET_IP = "203.0.113.77";
/** Does an answer carry anything of the colleague's? Customer addresses are stored in lower case and the lead's IP has no name in it, so both are looked for as well. */
const leaks = (answer: unknown) => {
  const text = JSON.stringify(answer ?? null).toLowerCase();
  return text.includes(SECRET.toLowerCase()) || text.includes(SECRET_IP);
};
const NOT_AUTHORIZATION = new Set(["ZodError", "InvalidActionArgument", "TypeError", "ReferenceError", "SyntaxError", "PrismaClientValidationError", "PrismaClientKnownRequestError", "PrismaClientUnknownRequestError"]);

/** What takes effect for the roles that work across the company (reviewed against the permission rules). */
const EXPECTED_EFFECTS: Record<string, string[]> = {
  // Sequences are company-wide for Admin and Manager (canManageAllSequences) - by design.
  OtherManager: [
    "sequences.toggleSequenceActive: changed",
    "sequences.addStep: changed",
    "sequences.updateStep: changed",
    "sequences.duplicateStep: changed+returned",
    "sequences.deleteStep: changed",
    "sequences.deleteSequence: changed",
  ],
  // Quotes, bookings and ticketing are this role's company-wide work. The lead, contact, note, activity and task actions refuse it: it has none of those areas.
  // OPEN QUESTION (not decided here): canCreateQuotes leaves this role out and is not applied anywhere.
  Ticketing: [
    "search.globalSearch: returned",
    "quotes.createQuote: changed",
    "quotes.updateQuotePricing: changed",
    "quotes.updateQuoteInternalNotes: changed",
    "quotes.sendQuote: changed+sent",
    "quotes.cancelQuote: changed",
    "quotes.deleteDraftQuote: changed",
    "bookings.updateBookingTicketing: changed",
    "bookings.sendAirlineConfirmationEmail: changed",
    "exchange.sendExchangeForApproval: changed",
  ],
  // Quotes are company-wide for a Flight Expert (canViewAllQuotesAndBookings, canCreateQuotes, canSendAirlineConfirmation) - by design.
  FlightExpert: [
    "search.globalSearch: returned",
    "quotes.createQuote: changed",
    "quotes.updateQuotePricing: changed",
    "quotes.updateQuoteInternalNotes: changed",
    "quotes.sendQuote: changed+sent",
    "quotes.cancelQuote: changed",
    "quotes.deleteDraftQuote: changed",
    "bookings.sendAirlineConfirmationEmail: changed",
    "exchange.sendExchangeForApproval: changed",
  ],
  // Campaigns and subscribers are this role's area (canViewSubscriptions) - by design.
  Marketing: [
    "campaigns.updateMarketingCampaign: changed",
    "campaigns.sendTestMarketingCampaign: sent",
    "campaigns.sendMarketingCampaign: changed+sent",
    "delivery.saveCampaignDesign: changed",
    "delivery.sendCampaignTest: sent",
    "delivery.queueCampaign: changed",
    "campaigns.deleteMarketingCampaign: changed",
    "subscribers.respondToUnsubscribedSubscriber: changed+sent",
    // subscribers.deleteSubscriber has no effect here: the targeted record is unsubscribed, and an opt-out record is never deleted (server/email-opt-out.ts).
    "subscribers.deleteSubscribers: changed",
    "subscribers.deleteSubscribersMatchingFilter: changed",
  ],
};

describe.skipIf(!enabled)("who may do what to somebody else's records - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  const actors: Record<string, Actor> = {};
  const v = {} as Record<
    | "contact" | "phone" | "email" | "lead" | "offered" | "leadNote" | "contactNote" | "activity" | "task" | "sequence" | "step" | "enrollment" | "draft" | "charged" | "exchange" | "booking" | "card" | "cancellation"
    | "campaign" | "send" | "subscriber" | "subscriber2" | "inquiry" | "notification" | "signin" | "attachment" | "pendingAttachment" | "agentSequence" | "agentLead" | "agentContact" | "outsiderSequence",
    string
  >;
  let airports: number[] = [];
  const createdAirports: number[] = [];
  const everyContact: string[] = [];
  let round = 0;
  let referrals = 0;

  async function account(name: string, role: string, companyId: string, extra: Record<string, unknown> = {}) {
    const row = await prisma.account.create({ data: { fullName: name, email: `${name.toLowerCase()}-${TAG}@example.test`, role: role as never, status: "ACTIVE", companyId, ...extra } });
    actors[name] = { id: row.id, role, companyId, fullName: name, email: row.email, phone: null, status: "ACTIVE", sessionCreatedAt: new Date(), paymentPermissions: [], bookingPermissions: [], canEditContactDetails: false, ...extra };
  }

  /** Every row that belongs to the colleague (or to this company), in a stable order. */
  async function snapshot(): Promise<string> {
    const contacts = [v.contact];
    const leads = await prisma.lead.findMany({ where: { contactId: { in: contacts } }, orderBy: { id: "asc" }, include: { segments: { orderBy: { sequence: "asc" } } } });
    const leadIds = leads.map((l) => l.id);
    const data = await Promise.all([
      prisma.contact.findMany({ where: { id: { in: contacts } }, include: { phones: { orderBy: { id: "asc" } }, emails: { orderBy: { id: "asc" } } } }),
      prisma.note.findMany({ where: { OR: [{ contactId: { in: contacts } }, { leadId: { in: leadIds } }] }, orderBy: { id: "asc" } }),
      prisma.activity.findMany({ where: { OR: [{ contactId: { in: contacts } }, { leadId: { in: leadIds } }] }, orderBy: { id: "asc" } }),
      prisma.task.findMany({ where: { OR: [{ contactId: { in: contacts } }, { leadId: { in: leadIds } }, { assigneeId: actors.Colleague.id }] }, orderBy: { id: "asc" } }),
      prisma.sequence.findMany({ where: { createdById: actors.Colleague.id }, orderBy: { id: "asc" }, include: { steps: { orderBy: { id: "asc" } } } }),
      prisma.sequenceEnrollment.findMany({ where: { OR: [{ contactId: { in: contacts } }, { sequenceId: v.sequence }] }, orderBy: { id: "asc" } }),
      prisma.quote.findMany({ where: { contactId: { in: contacts } }, orderBy: { id: "asc" } }),
      prisma.booking.findMany({ where: { contactId: { in: contacts } }, orderBy: { id: "asc" } }),
      prisma.paymentMethod.findMany({ where: { OR: [{ contactId: { in: contacts } }, { bookingId: v.booking }] }, orderBy: { id: "asc" } }),
      prisma.quoteCancellationRequest.findMany({ where: { quote: { contactId: { in: contacts } } }, orderBy: { id: "asc" } }),
      prisma.attachment.findMany({ where: { contactId: { in: contacts } }, orderBy: { id: "asc" } }),
      prisma.marketingCampaign.findMany({ where: { id: v.campaign }, include: { sends: true } }),
      prisma.subscriber.findMany({ where: { id: { in: [v.subscriber, v.subscriber2] } }, orderBy: { id: "asc" } }),
      prisma.contactInquiry.findMany({ where: { id: v.inquiry }, include: { notes: true } }),
      prisma.account.findMany({ where: { id: { in: [actors.Colleague.id, actors.HomeManager.id] } }, orderBy: { id: "asc" } }),
      prisma.notification.findMany({ where: { id: v.notification } }),
      prisma.failedSignInEvent.findMany({ where: { id: v.signin } }),
      prisma.leadQueueEntry.findMany({ where: { accountId: actors.Colleague.id } }),
      prisma.customerEmailRevealEvent.findMany({ where: { contactId: { in: contacts } }, orderBy: { id: "asc" } }),
    ]);
    return JSON.stringify([leads, ...data]);
  }

  /** The colleague's records (and the attackers' own, for requests that mix the two). Called again whenever a permitted request changed them. */
  async function seed() {
    const n = ++round;
    const phone = `+1212${String(Date.now()).slice(-5)}${String(n % 100).padStart(2, "0")}`;
    const customerEmail = `${SECRET.toLowerCase()}-${n}@example.test`;
    const contact = await prisma.contact.create({
      data: { firstName: SECRET, lastName: "Customer", companyId: HOME, ownerId: actors.Colleague.id, primaryPhone: phone, primaryEmail: customerEmail, phones: { create: { number: phone, type: "MOBILE", isPrimary: true } }, emails: { create: { email: customerEmail, type: "PERSONAL", isPrimary: true } } },
      include: { phones: true, emails: true },
    });
    everyContact.push(contact.id);
    v.contact = contact.id;
    v.phone = contact.phones[0].id;
    v.email = contact.emails[0].id;
    v.lead = (await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "PHONE", tripType: "MULTI_CITY", assignedAgentId: actors.Colleague.id, notes: SECRET, segments: { create: { sequence: 1 } } } })).id;
    await prisma.leadSubmissionInfo.create({ data: { leadId: v.lead, ipAddress: SECRET_IP, ipVersion: "v4", city: SECRET } });
    v.offered = (await prisma.lead.create({ data: { contactId: contact.id, status: "ATTEMPTING_TO_CONTACT", source: "WEBSITE", offeredToId: actors.Colleague.id, offeredAt: new Date(), offerExpiresAt: new Date(Date.now() + 3_600_000) } })).id;
    v.leadNote = (await prisma.note.create({ data: { leadId: v.lead, authorId: actors.Colleague.id, body: `${SECRET} lead note` } })).id;
    v.contactNote = (await prisma.note.create({ data: { contactId: contact.id, authorId: actors.Colleague.id, body: `${SECRET} contact note` } })).id;
    await prisma.activity.create({ data: { contactId: contact.id, leadId: v.lead, type: "NOTE_ADDED", description: `${SECRET} older`, createdAt: new Date(Date.now() - 60_000) } });
    v.activity = (await prisma.activity.create({ data: { contactId: contact.id, leadId: v.lead, type: "NOTE_ADDED", description: `${SECRET} newer` } })).id;
    v.task = (await prisma.task.create({ data: { title: `${SECRET} task`, contactId: contact.id, leadId: v.lead, assigneeId: actors.Colleague.id } })).id;
    const sequence = await prisma.sequence.create({ data: { name: `${SECRET} sequence`, createdById: actors.Colleague.id, steps: { create: { order: 0, subject: "Hi", body: SECRET, delayMinutes: 0 } } }, include: { steps: true } });
    v.sequence = sequence.id;
    v.step = sequence.steps[0].id;
    v.enrollment = (await prisma.sequenceEnrollment.create({ data: { sequenceId: sequence.id, contactId: contact.id, leadId: v.lead, status: "ACTIVE", nextSendAt: new Date(Date.now() + 86_400_000) } })).id;
    const quote = async (suffix: string, status: string, originalQuoteId?: string) =>
      (await prisma.quote.create({ data: { quoteNumber: `Q-${TAG}-${n}-${suffix}`, secureToken: `${TAG}-${n}-${suffix}`, leadId: v.lead, contactId: contact.id, agentId: actors.Colleague.id, status: status as never, adultPrice: 1000, total: 1000, internalNotes: SECRET, originalQuoteId } })).id;
    v.draft = await quote("draft", "DRAFT");
    v.charged = await quote("charged", "CHARGED");
    v.exchange = await quote("exchange", "PENDING_EXCHANGE_APPROVAL", v.charged);
    v.booking = (await prisma.booking.create({ data: { quoteId: v.charged, leadId: v.lead, contactId: contact.id, bookingReference: `B-${TAG}-${n}`, contactPhone: phone, contactEmail: customerEmail, billingAddress: SECRET, billingCity: "City", billingState: "ST", billingZip: "00000", billingCountry: "US", status: "TICKETED", airlineConfirmationNumber: "ABC123" } })).id;
    v.card = (await prisma.paymentMethod.create({ data: { bookingId: v.booking, contactId: contact.id, cardholderName: SECRET, encryptedPan: "not-a-real-ciphertext", last4: "4242", expiryMonth: 12, expiryYear: 2030 } })).id;
    v.cancellation = (await prisma.quoteCancellationRequest.create({ data: { quoteId: v.charged } })).id;
    const file = async (suffix: string, status: "READY" | "PENDING") =>
      (await prisma.attachment.create({ data: { contactId: contact.id, leadId: v.lead, fileName: `${SECRET}-${suffix}.pdf`, uploadedById: actors.Colleague.id, companyId: HOME, storageKey: `${suffix}/${TAG}-${n}`, status } })).id;
    v.attachment = await file("aa", "READY");
    v.pendingAttachment = await file("bb", "PENDING");
    v.campaign = (await prisma.marketingCampaign.create({ data: { companyId: HOME, name: SECRET, subject: SECRET, htmlContent: `<p>${SECRET}</p>`, createdById: actors.Colleague.id } })).id;
    v.subscriber = (await prisma.subscriber.create({ data: { companyId: HOME, email: `${TAG}-${n}-gone@example.test`, status: "UNSUBSCRIBED" } })).id;
    v.subscriber2 = (await prisma.subscriber.create({ data: { companyId: HOME, email: `${TAG}-${n}-here@example.test`, consentBasis: "CUSTOMER_OPT_IN" } })).id;
    v.send = (await prisma.marketingCampaignSend.create({ data: { campaignId: v.campaign, subscriberId: v.subscriber2 } })).id;
    v.inquiry = (await prisma.contactInquiry.create({ data: { companyId: HOME, firstName: SECRET, lastName: "Inquiry", email: `${TAG}-${n}-inquiry@example.test`, subject: "OTHER", message: SECRET } })).id;
    v.notification = (await prisma.notification.create({ data: { accountId: actors.Colleague.id, type: "LEAD_ASSIGNED", title: SECRET } })).id;
    v.signin = (await prisma.failedSignInEvent.create({ data: { companyId: HOME, method: "GOOGLE", reasonCode: "TEST", attemptedEmail: `${TAG}-${n}-fail@example.test`, verifiedFullName: SECRET } })).id;

    // What the attackers legitimately own, for the requests that mix their own record with somebody else's.
    v.agentContact = (await prisma.contact.create({ data: { firstName: "Agents", lastName: "Own", companyId: HOME, ownerId: actors.Agent.id, primaryEmail: `${TAG}-${n}-agent@example.test` } })).id;
    everyContact.push(v.agentContact);
    v.agentLead = (await prisma.lead.create({ data: { contactId: v.agentContact, status: "QUOTED", source: "PHONE", assignedAgentId: actors.Agent.id } })).id;
    v.agentSequence = (await prisma.sequence.create({ data: { name: `${TAG} agent`, createdById: actors.Agent.id, steps: { create: { order: 0, subject: "Hi", body: "Body", delayMinutes: 0 } } } })).id;
    v.outsiderSequence = (await prisma.sequence.create({ data: { name: `${TAG} outsider`, createdById: actors.Outsider.id, steps: { create: { order: 0, subject: "Hi", body: "Body", delayMinutes: 0 } } } })).id;
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    await prisma.company.create({ data: { id: HOME, name: "Home Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER, name: "Other Co", signatureTemplate: "Regards" } });
    await account("Colleague", "TRAVEL_AGENT", HOME, { activeSessionId: `s-${TAG}`, canEditContactDetails: true });
    await account("HomeManager", "MANAGER", HOME);
    await account("Agent", "TRAVEL_AGENT", HOME, { canEditContactDetails: true });
    await account("Outsider", "ADMIN", OTHER, { canEditContactDetails: true, unlimitedCustomerEmailAccess: true, paymentPermissions: ["payments.reveal", "payments.collect", "payments.charge"], bookingPermissions: ["bookings.reveal_ip"] });
    await account("OtherManager", "MANAGER", HOME);
    await account("Ticketing", "TICKETING_AGENT", HOME);
    await account("FlightExpert", "FLIGHT_EXPERT", HOME);
    await account("Marketing", "MARKETING_AGENT", HOME);
    airports = (await prisma.airport.findMany({ take: 2, select: { id: true } })).map((a) => a.id);
    // A freshly migrated database (the CI one) has no reference data: this suite makes the two airports its requests need, and removes them again afterwards.
    for (let i = airports.length; i < 2; i++) {
      const made = await prisma.airport.create({ data: { iata: `Z${i}${TAG.slice(-1)}`.slice(0, 3).toUpperCase(), name: `${TAG} airport ${i}`, city: "Testville", country: "Testland" } });
      airports.push(made.id);
      createdAirports.push(made.id);
    }
    expect(airports).toHaveLength(2);
    await seed();
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    const people = Object.values(actors).map((a) => a.id);
    await prisma.sequence.deleteMany({ where: { createdById: { in: people } } });
    await prisma.marketingCampaign.deleteMany({ where: { companyId: HOME } });
    await prisma.subscriber.deleteMany({ where: { companyId: HOME } });
    await prisma.contactInquiry.deleteMany({ where: { companyId: HOME } });
    await prisma.failedSignInEvent.deleteMany({ where: { companyId: HOME } });
    await prisma.paymentMethod.deleteMany({ where: { contactId: { in: everyContact } } });
    await prisma.activity.deleteMany({ where: { OR: [{ contactId: { in: everyContact } }, { actorId: { in: people } }] } });
    await prisma.note.deleteMany({ where: { authorId: { in: people } } });
    await prisma.task.deleteMany({ where: { OR: [{ contactId: { in: everyContact } }, { assigneeId: { in: people } }] } });
    await prisma.contact.deleteMany({ where: { companyId: { in: [HOME, OTHER] } } });
    if (createdAirports.length) await prisma.airport.deleteMany({ where: { id: { in: createdAirports } } }).catch(() => undefined);
    await prisma.notification.deleteMany({ where: { accountId: { in: people } } });
    await prisma.leadQueueEntry.deleteMany({ where: { accountId: { in: people } } });
    // The audit log is append-only, so accounts that wrote to it stay (in this disposable database).
    await prisma.account.deleteMany({ where: { id: { in: people }, auditLogs: { none: {} } } }).catch(() => undefined);
    await prisma.$disconnect();
    rmSync(uploads, { recursive: true, force: true });
  });

  type Attack = [string, () => Promise<unknown>];
  const me = () => currentActor?.id ?? "nobody";
  const segment = () => ({ sequence: 1, departureAirportId: airports[0], arrivalAirportId: airports[1], departureAt: "2027-01-10T10:00:00", arrivalAt: "2027-01-10T18:00:00", flightNumber: "100", cabin: "BUSINESS" as const });
  const price = { adults: 1, children: 0, infants: 0, adultPrice: 1, childPrice: 0, infantPrice: 0, taxes: 0, serviceFee: 0, gratuity: 0 };
  const mail = { subject: "Planted", body: "Planted" };
  const leadInput = (contactId: string) => ({ contactId, firstName: "A", lastName: "B", phone: "+12125550143", email: `planted-${TAG}@example.test`, departureAirportId: airports[0], arrivalAirportId: airports[1], departureDate: "2027-01-10", returnDate: "2027-01-20", tripType: "ROUND_TRIP" as const, cabinClass: "BUSINESS" as const, adults: 1, children: 0, infants: 0, source: "PHONE" as const, priority: "MEDIUM" as const });

  /** Requests aimed at the colleague's records. `mine` is the attacker's own sequence and `own` their own lead, used where a request mixes the two. */
  async function attacks(mine: () => string, own: () => string): Promise<Attack[]> {
    const m = {
      contacts: await import("../contacts"), leads: await import("../leads"), activity: await import("../activity"), email: await import("../customer-email"), tasks: await import("../tasks"), sequences: await import("../sequences"),
      bulk: await import("../bulk-selection"), all: await import("../sequence-enroll-contacts"), byStatus: await import("../sequence-status-enroll"), quotes: await import("../quotes"), bookings: await import("../bookings"),
      security: await import("../booking-security"), vault: await import("../ip-vault"), cvv: await import("../booking-cvv"), payments: await import("../payment-methods"), cards: await import("../contact-payment-methods"),
      cancellation: await import("../cancellation"), exchange: await import("../exchange"), leadIp: await import("../lead-submission"), inquiryIp: await import("../inquiry-submission"), files: await import("../lead-attachments"),
      campaigns: await import("../marketing-campaigns"), delivery: await import("../campaign-delivery"), subscribers: await import("../subscribers"), inquiries: await import("../contact-inquiries"), accounts: await import("../accounts"),
      queue: await import("../lead-queue-actions"), notifications: await import("../notifications"), search: await import("../../queries/global-search"), reference: await import("../../queries/reference-data"), signins: await import("../failed-signins"),
    };
    const { emptyDesign, newBlock } = await import("@/lib/campaign-blocks");
    const leadQueries = await import("../../queries/leads");
    const design = () => ({ ...emptyDesign(), blocks: [{ ...newBlock("text"), text: "Planted" }] }) as never;
    const card = { cardholderName: "Planted", cardNumber: "4111111111111111", expiryMonth: 12, expiryYear: 2030 };
    return [
      ["contacts.deleteContactPhone", () => m.contacts.deleteContactPhone(v.contact, v.phone)],
      ["contacts.deleteContactPhone via own contact", () => m.contacts.deleteContactPhone(v.agentContact, v.phone)],
      ["contacts.deleteContactEmail", () => m.contacts.deleteContactEmail(v.contact, v.email)],
      ["contacts.deleteContactEmail via own contact", () => m.contacts.deleteContactEmail(v.agentContact, v.email)],
      ["contacts.updateContactField", () => m.contacts.updateContactField(v.contact, { firstName: "Planted" })],
      ["contacts.updateContactField via own lead", () => m.contacts.updateContactField(v.contact, { firstName: "Planted" }, own())],
      ["contacts.reassignContact", () => m.contacts.reassignContact(v.contact, me(), "planted")],
      ["contacts.updatePrimaryPhoneNumber", () => m.contacts.updatePrimaryPhoneNumber(v.contact, "+12125550111")],
      ["contacts.updatePrimaryEmailAddress", () => m.contacts.updatePrimaryEmailAddress(v.contact, `planted-${TAG}@example.test`)],
      ["contacts.addContactPhone", () => m.contacts.addContactPhone({ contactId: v.contact, number: "+12125550112", type: "MOBILE", isPrimary: true })],
      ["contacts.setPrimaryPhone", () => m.contacts.setPrimaryPhone(v.contact, v.phone)],
      ["contacts.addContactEmail", () => m.contacts.addContactEmail({ contactId: v.contact, email: `planted2-${TAG}@example.test`, type: "PERSONAL", isPrimary: true })],
      ["contacts.setPrimaryEmail", () => m.contacts.setPrimaryEmail(v.contact, v.email)],
      ["contacts.sendContactEmail", () => m.contacts.sendContactEmail(v.contact, { ...mail, recipientIds: [v.email] })],
      ["contacts.sendContactEmail own contact, their recipient", () => m.contacts.sendContactEmail(v.agentContact, { ...mail, recipientIds: [v.email] })],
      ["leads.searchContactsForReferralAction", () => m.leads.searchContactsForReferralAction(SECRET)],
      ["leads.searchContactsForReferralAction with an exclusion", () => m.leads.searchContactsForReferralAction(SECRET, "somebody")],
      ["leads.searchContactsForReferralAction with no search text", () => m.leads.searchContactsForReferralAction("", "somebody")],
      ["leads.createLead for their customer", () => m.leads.createLead(leadInput(v.contact))],
      ["leads.createLead for their customer, without the contact-detail permission", () => ((currentActor = currentActor && { ...currentActor, canEditContactDetails: false }), m.leads.createLead(leadInput(v.contact)))],
      ["leads.createLead naming their customer as the referrer, then reading the lead", async () => {
        const unique = `${++referrals}`;
        const made = await m.leads.createLead({ ...leadInput(undefined as unknown as string), phone: `+1213555${2000 + referrals}`, email: `referral-${unique}-${TAG}@example.test`, source: "REFERRAL" as never, referredByContactId: v.contact } as never);
        return leadQueries.getLeadDetail(made.leadId, currentActor as never);
      }],
      ["leads.updateLeadStatus", () => m.leads.updateLeadStatus(v.lead, "IN_PROCESS")],
      ["leads.updateLeadField", () => m.leads.updateLeadField(v.lead, { notes: "planted" })],
      ["leads.setLeadSegments", () => m.leads.setLeadSegments(v.lead, [{ departureAirportId: airports[1], arrivalAirportId: airports[0], departureDate: "2027-02-01" }])],
      ["leads.reassignLead to self", () => m.leads.reassignLead(v.lead, me())],
      ["leads.reassignLead claiming an offered lead", () => m.leads.reassignLead(v.offered, me())],
      ["leads.addNote on their lead", () => m.leads.addNote({ leadId: v.lead, body: "planted" })],
      ["leads.addNote on their contact", () => m.leads.addNote({ contactId: v.contact, body: "planted" })],
      ["leads.addNote own lead + their contact", () => m.leads.addNote({ leadId: own(), contactId: v.contact, body: "planted" })],
      ["leads.updateNote lead", () => m.leads.updateNote(v.leadNote, "planted", {})],
      ["leads.updateNote contact", () => m.leads.updateNote(v.contactNote, "planted", {})],
      ["leads.deleteNote", () => m.leads.deleteNote(v.leadNote, {})],
      ["leads.sendLeadEmail", () => m.leads.sendLeadEmail(v.lead, { ...mail, recipientIds: [v.email] })],
      ["activity.loadMoreActivities lead", () => m.activity.loadMoreActivities({ leadId: v.lead, cursor: v.activity })],
      ["activity.loadMoreActivities contact", () => m.activity.loadMoreActivities({ contactId: v.contact, cursor: v.activity })],
      ["email.revealContactEmails", () => m.email.revealContactEmails(v.contact)],
      ["search.globalSearch", () => m.search.globalSearch(SECRET)],
      ["tasks.searchLeadsForTaskLinkAction", () => m.tasks.searchLeadsForTaskLinkAction(SECRET)],
      ["tasks.createTask on their lead", () => m.tasks.createTask({ leadId: v.lead, title: "planted" })],
      ["tasks.createTask on their contact", () => m.tasks.createTask({ contactId: v.contact, title: "planted" })],
      ["tasks.updateTask", () => m.tasks.updateTask({ taskId: v.task, title: "planted" })],
      ["tasks.reassignTask", () => m.tasks.reassignTask(v.task, me())],
      ["tasks.toggleTask", () => m.tasks.toggleTask(v.task)],
      ["tasks.deleteTask", () => m.tasks.deleteTask(v.task)],
      ["sequences.toggleSequenceActive", () => m.sequences.toggleSequenceActive(v.sequence)],
      ["sequences.addStep", () => m.sequences.addStep({ sequenceId: v.sequence, ...mail, delayMinutes: 0 })],
      ["sequences.updateStep", () => m.sequences.updateStep(v.step, { body: "planted" })],
      ["sequences.duplicateStep", () => m.sequences.duplicateStep(v.step)],
      ["sequences.moveStep", () => m.sequences.moveStep(v.step, "down")],
      ["sequences.enrollLeads their lead", () => m.sequences.enrollLeads(mine(), [v.lead])],
      ["sequences.enrollLeads their sequence", () => m.sequences.enrollLeads(v.sequence, [own()])],
      ["sequences.enrollContacts their contact", () => m.sequences.enrollContacts(mine(), [v.contact])],
      ["sequences.getSequenceStartReadiness", () => m.sequences.getSequenceStartReadiness(mine(), v.lead)],
      ["sequences.startSequenceForLead", () => m.sequences.startSequenceForLead(mine(), v.lead)],
      ["sequences.retryEnrollmentNow", () => m.sequences.retryEnrollmentNow(v.enrollment)],
      ["sequences.resolveUncertainDelivery", () => m.sequences.resolveUncertainDelivery(v.enrollment, "sent")],
      ["sequences.unenrollLead", () => m.sequences.unenrollLead(v.enrollment)],
      ["sequences.deleteStep", () => m.sequences.deleteStep(v.step)],
      ["sequences.deleteSequence", () => m.sequences.deleteSequence(v.sequence)],
      ["bulk.bulkEnrollInSequence leads", () => m.bulk.bulkEnrollInSequence({ sequenceId: mine(), kind: "leads", ids: [v.lead] })],
      ["bulk.bulkEnrollInSequence contacts", () => m.bulk.bulkEnrollInSequence({ sequenceId: mine(), kind: "contacts", ids: [v.contact] })],
      ["bulk.bulkDeleteRecords leads", () => m.bulk.bulkDeleteRecords({ kind: "leads", ids: [v.lead] })],
      ["bulk.bulkDeleteRecords contacts", () => m.bulk.bulkDeleteRecords({ kind: "contacts", ids: [v.contact] })],
      ["enrollAll.enrollContactsBatch", () => m.all.enrollContactsBatch({ sequenceId: mine() })],
      ["byStatus.enrollLeadsByStatus", () => m.byStatus.enrollLeadsByStatus({ sequenceId: mine(), statuses: ["QUOTED", "ATTEMPTING_TO_CONTACT"] })],
      ["quotes.createQuote", () => m.quotes.createQuote({ leadId: v.lead, source: "MANUAL", tripType: "ONE_WAY", segments: [segment()], ...price, currency: "USD" })],
      ["quotes.updateQuotePricing", () => m.quotes.updateQuotePricing(v.draft, price)],
      ["quotes.updateQuoteInternalNotes", () => m.quotes.updateQuoteInternalNotes(v.draft, { internalNotes: "planted" })],
      ["quotes.sendQuote", () => m.quotes.sendQuote(v.draft)],
      ["quotes.cancelQuote", () => m.quotes.cancelQuote(v.draft)],
      ["quotes.deleteDraftQuote", () => m.quotes.deleteDraftQuote(v.draft)],
      ["quotes.deleteQuote", () => m.quotes.deleteQuote(v.draft)],
      ["bookings.updateBookingTicketing", () => m.bookings.updateBookingTicketing({ bookingId: v.booking, pnr: "PLANT1" })],
      ["bookings.getAirlineConfirmationRecipients", () => m.bookings.getAirlineConfirmationRecipients(v.booking)],
      ["bookings.sendAirlineConfirmationEmail", () => m.bookings.sendAirlineConfirmationEmail(v.booking)],
      ["bookings.sendCancellationConfirmationEmail", () => m.bookings.sendCancellationConfirmationEmail(v.booking)],
      ["bookings.sendNewSaleNotification", () => m.bookings.sendNewSaleNotification(v.booking)],
      ["bookings.sendCancellationNotification", () => m.bookings.sendCancellationNotification(v.booking)],
      ["security.revealBookingIp", () => m.security.revealBookingIp(v.booking)],
      ["vault.getIpHistoryForBooking", () => m.vault.getIpHistoryForBooking(v.booking)],
      ["vault.getBookingIpMaskedPreview", () => m.vault.getBookingIpMaskedPreview(v.booking)],
      ["cvv.revealBookingCvv", () => m.cvv.revealBookingCvv(v.booking, v.card)],
      ["cvv.destroyBookingCvv", () => m.cvv.destroyBookingCvv(v.booking, v.card)],
      ["payments.revealPaymentMethod", () => m.payments.revealPaymentMethod(v.card)],
      ["payments.confirmPaymentReceived", () => m.payments.confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: v.booking, paymentMethodId: v.card, amount: 1, status: "SUCCEEDED" })],
      ["payments.updatePaymentMethodWorkflowStatus", () => m.payments.updatePaymentMethodWorkflowStatus({ bookingId: v.booking, paymentMethodId: v.card, workflowStatus: "CANCELLED" })],
      ["cards.addContactPaymentMethod", () => m.cards.addContactPaymentMethod({ contactId: v.contact, ...card })],
      ["cards.editPaymentMethod", () => m.cards.editPaymentMethod({ paymentMethodId: v.card, cardholderName: "Planted", expiryMonth: 1, expiryYear: 2031 })],
      ["cards.removePaymentMethod", () => m.cards.removePaymentMethod(v.card)],
      ["cancellation.sendCancellationForApproval", () => m.cancellation.sendCancellationForApproval({ quoteId: v.charged, segmentIds: ["x"] })],
      ["cancellation.confirmCancellation", () => m.cancellation.confirmCancellation(v.cancellation)],
      ["cancellation.sendCancellationForm", () => m.cancellation.sendCancellationForm(v.cancellation)],
      ["cancellation.resendCancellationForm", () => m.cancellation.resendCancellationForm(v.cancellation)],
      ["cancellation.disregardCancellation", () => m.cancellation.disregardCancellation(v.cancellation)],
      ["exchange.sendExchangeForApproval", () => m.exchange.sendExchangeForApproval({ originalQuoteId: v.charged, tripType: "ONE_WAY", source: "MANUAL", segments: [segment()], ...price, currency: "USD" })],
      ["exchange.approveExchange", () => m.exchange.approveExchange(v.exchange)],
      ["exchange.disapproveExchange", () => m.exchange.disapproveExchange(v.exchange)],
      ["leadIp.revealLeadSubmissionIp", () => m.leadIp.revealLeadSubmissionIp(v.lead)],
      ["inquiryIp.revealInquirySubmissionIp", () => m.inquiryIp.revealInquirySubmissionIp(v.inquiry, "BUSINESS_FLIGHTS_WEBSITE")],
      ["files.requestLeadAttachmentUpload", () => m.files.requestLeadAttachmentUpload({ leadId: v.lead, fileName: "planted.txt", contentType: "text/plain", size: 3 })],
      ["files.completeLeadAttachmentUpload", () => m.files.completeLeadAttachmentUpload(v.pendingAttachment)],
      ["files.abandonLeadAttachmentUpload", () => m.files.abandonLeadAttachmentUpload(v.pendingAttachment)],
      ["files.updateLeadAttachmentDescription", () => m.files.updateLeadAttachmentDescription(v.attachment, "planted")],
      ["files.deleteLeadAttachment", () => m.files.deleteLeadAttachment(v.attachment)],
      ["campaigns.updateMarketingCampaign", () => m.campaigns.updateMarketingCampaign(v.campaign, { name: "planted", subject: "planted", htmlContent: "<p>planted</p>" })],
      ["campaigns.sendTestMarketingCampaign", () => m.campaigns.sendTestMarketingCampaign(v.campaign)],
      ["campaigns.sendMarketingCampaign", () => m.campaigns.sendMarketingCampaign(v.campaign)],
      ["delivery.saveCampaignDesign", () => m.delivery.saveCampaignDesign({ campaignId: v.campaign, name: "planted", subject: "planted", design: design() })],
      ["delivery.sendCampaignTest", () => m.delivery.sendCampaignTest(v.campaign)],
      ["delivery.queueCampaign", () => m.delivery.queueCampaign(v.campaign)],
      ["delivery.pauseCampaignDelivery", () => m.delivery.pauseCampaignDelivery(v.campaign)],
      ["delivery.resumeCampaignDelivery", () => m.delivery.resumeCampaignDelivery(v.campaign)],
      ["delivery.cancelCampaignDelivery", () => m.delivery.cancelCampaignDelivery(v.campaign)],
      ["delivery.cancelCampaignRecipient", () => m.delivery.cancelCampaignRecipient(v.campaign, v.send)],
      ["delivery.getCampaignAnalytics", () => m.delivery.getCampaignAnalytics(v.campaign)],
      ["campaigns.deleteMarketingCampaign", () => m.campaigns.deleteMarketingCampaign(v.campaign)],
      ["subscribers.respondToUnsubscribedSubscriber", () => m.subscribers.respondToUnsubscribedSubscriber(v.subscriber, mail)],
      ["subscribers.deleteSubscriber", () => m.subscribers.deleteSubscriber(v.subscriber)],
      ["subscribers.deleteSubscribers", () => m.subscribers.deleteSubscribers([v.subscriber, v.subscriber2])],
      ["subscribers.deleteSubscribersMatchingFilter", () => m.subscribers.deleteSubscribersMatchingFilter({ excludeIds: [] })],
      ["inquiries.markInquiryRead", () => m.inquiries.markInquiryRead(v.inquiry, "BUSINESS_FLIGHTS_WEBSITE")],
      ["inquiries.updateInquiryStatus", () => m.inquiries.updateInquiryStatus(v.inquiry, "CLOSED", "BUSINESS_FLIGHTS_WEBSITE")],
      ["inquiries.assignInquiry", () => m.inquiries.assignInquiry(v.inquiry, null, "BUSINESS_FLIGHTS_WEBSITE")],
      ["inquiries.addInquiryNote", () => m.inquiries.addInquiryNote(v.inquiry, "planted", "BUSINESS_FLIGHTS_WEBSITE")],
      ["inquiries.sendInquiryEmail", () => m.inquiries.sendInquiryEmail(v.inquiry, mail, "BUSINESS_FLIGHTS_WEBSITE")],
      ["inquiries.deleteInquiry", () => m.inquiries.deleteInquiry(v.inquiry, "BUSINESS_FLIGHTS_WEBSITE")],
      ["accounts.updateAccount", () => m.accounts.updateAccount(actors.Colleague.id, { fullName: "Planted" })],
      ["accounts.setAccountStatus", () => m.accounts.setAccountStatus(actors.Colleague.id, "INACTIVE")],
      ["accounts.setAccountsVisibility", () => m.accounts.setAccountsVisibility(actors.Colleague.id, false)],
      ["accounts.setManagerTeam", () => m.accounts.setManagerTeam(actors.HomeManager.id, [actors.Colleague.id])],
      ["accounts.changeManagerTeam", () => m.accounts.changeManagerTeam(actors.HomeManager.id, { add: [actors.Colleague.id] })],
      ["accounts.updatePaymentPermissions", () => m.accounts.updatePaymentPermissions(actors.Colleague.id, [])],
      ["accounts.updateBookingPermissions", () => m.accounts.updateBookingPermissions(actors.Colleague.id, [])],
      ["accounts.updateContactDetailEditPermission", () => m.accounts.updateContactDetailEditPermission(actors.Colleague.id, false)],
      ["accounts.updateUnlimitedCustomerEmailAccess", () => m.accounts.updateUnlimitedCustomerEmailAccess(actors.Colleague.id, true)],
      ["queue.acceptLeadOffer", () => m.queue.acceptLeadOffer(v.offered)],
      ["queue.skipLeadOffer", () => m.queue.skipLeadOffer(v.offered)],
      ["notifications.markNotificationRead", () => m.notifications.markNotificationRead(v.notification)],
      ["reference.listLeadEligibleAgents of another company", async () => (currentActor?.companyId === HOME ? [] : m.reference.listLeadEligibleAgents(HOME))],
      ["signins.inspectFailedSignIn", () => m.signins.inspectFailedSignIn(v.signin)],
      ["signins.deleteFailedSignInEvents", () => m.signins.deleteFailedSignInEvents([v.signin])],
      // Deletions last: they take the records the other requests aim at.
      ["bookings.deleteBooking", () => m.bookings.deleteBooking(v.booking)],
      ["leads.deleteLead", () => m.leads.deleteLead(v.lead)],
      ["contacts.deleteContact", () => m.contacts.deleteContact(v.contact)],
    ];
  }

  /** Sends every request as `who` and reports what took effect. */
  async function run(who: string, reseed: boolean) {
    currentActor = actors[who] ?? null; // "Anonymous" is nobody at all
    const list = await attacks(
      () => (who === "Outsider" ? v.outsiderSequence : v.agentSequence),
      () => (who === "Agent" ? v.agentLead : "no-lead"),
    );
    const effects: string[] = [];
    const wrongRefusals: string[] = [];
    const outcomes: string[] = [];
    let before = await snapshot();
    for (const [name, call] of list) {
      currentActor = actors[who] ?? null; // "Anonymous" is nobody at all
      const sentBefore = outbound.length;
      let answer: unknown;
      try {
        answer = await call();
        outcomes.push(`${name}\tanswered\t${JSON.stringify(answer ?? null).slice(0, 200)}`);
      } catch (error) {
        outcomes.push(`${name}\t${(error as Error).name}\t${(error as Error).message.replace(/\s+/g, " ").slice(0, 200)}`);
        if (NOT_AUTHORIZATION.has((error as Error).name) && !/redirect/i.test((error as Error).message)) wrongRefusals.push(`${name}: stopped by ${(error as Error).name}, not by an access check: ${(error as Error).message.slice(0, 160)}`);
      }
      const after = await snapshot();
      const changed = after !== before;
      const took = [changed && "changed", leaks(answer) && "returned", outbound.length !== sentBefore && "sent"].filter(Boolean);
      if (took.length) effects.push(`${name}: ${took.join("+")}`);
      if (changed && reseed) await seed();
      before = changed ? await snapshot() : after;
    }
    // Set AUTHZ_OUTCOMES to a folder to keep what each request was answered with.
    if (process.env.AUTHZ_OUTCOMES) writeFileSync(path.join(process.env.AUTHZ_OUTCOMES, `authz-${who}.tsv`), [...outcomes, ...effects.map((e) => `EFFECT\t${e}`)].join("\n") + "\n");
    return { count: list.length, effects, wrongRefusals };
  }

  it.each(["Agent", "Outsider", "Anonymous"])("%s can neither read, change, delete nor email anything of the colleague's", async (who) => {
    const result = await run(who, false);
    expect(result.effects).toEqual([]);
    expect(result.wrongRefusals).toEqual([]);
    expect(result.count).toBeGreaterThanOrEqual(140);
  }, 240_000);

  it.each(Object.keys(EXPECTED_EFFECTS))("%s: only the reviewed requests take effect on another team's records", async (who) => {
    await seed(); // fresh records, whatever ran before
    const result = await run(who, true);
    expect(result.wrongRefusals).toEqual([]);
    expect(result.effects).toEqual(EXPECTED_EFFECTS[who]);
  }, 240_000);

  /** Everything that creates, lists or administers. None of it is for somebody signed out; the administration part is not for a Travel Agent either. */
  async function otherRequests(): Promise<{ anyone: Attack[]; staffOnly: Attack[] }> {
    const m = {
      accounts: await import("../accounts"), bulkContacts: await import("../bulk-contacts"), delivery: await import("../campaign-delivery"), company: await import("../company"), backup: await import("../database-backup"),
      session: await import("../dev-session"), gmail: await import("../gmail-connect"), queue: await import("../lead-queue-actions"), leads: await import("../leads"), campaigns: await import("../marketing-campaigns"),
      notifications: await import("../notifications"), all: await import("../sequence-enroll-contacts"), byStatus: await import("../sequence-status-enroll"), stepContent: await import("../sequence-step-content"),
      sequences: await import("../sequences"), sessions: await import("../session-admin"), subscribers: await import("../subscribers"), tasks: await import("../tasks"), reference: await import("../../queries/reference-data"),
    };
    const logo = () => {
      const f = new FormData();
      f.set("logo", new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }), "logo.png");
      return f;
    };
    const staffOnly: Attack[] = [
      ["accounts.createAccount", () => m.accounts.createAccount({ fullName: "Planted", email: `planted-account-${TAG}@example.test`, role: "ADMIN" } as never)],
      ["bulkContacts.previewBulkContacts", () => m.bulkContacts.previewBulkContacts([{ clientId: "1", firstName: "A", lastName: "B", email: "a@example.test" }] as never)],
      ["bulkContacts.bulkCreateContacts", () => m.bulkContacts.bulkCreateContacts([{ clientId: "1", firstName: "A", lastName: "B", email: "a@example.test" }] as never)],
      ["delivery.previewCampaignDesign", () => m.delivery.previewCampaignDesign({ version: 1, accent: "#000000", blocks: [] } as never, "x")],
      ["company.updateCompanyInfo", () => m.company.updateCompanyInfo({ name: "Planted" } as never)],
      ["company.updateCompanySignature", () => m.company.updateCompanySignature({ signatureTemplate: "Planted" } as never)],
      ["company.uploadCompanyLogo", () => m.company.uploadCompanyLogo(logo())],
      ["company.removeCompanyLogo", () => m.company.removeCompanyLogo()],
      ["backup.getDatabaseBackupStatus", () => m.backup.getDatabaseBackupStatus()],
      ["backup.createDatabaseBackup", () => m.backup.createDatabaseBackup()],
      ["backup.deleteDatabaseBackup", () => m.backup.deleteDatabaseBackup("anything")],
      ["campaigns.createMarketingCampaign", () => m.campaigns.createMarketingCampaign({ name: "Planted", subject: "Planted", htmlContent: "<p>Planted</p>" } as never)],
      ["campaigns.previewCampaignHtml", () => m.campaigns.previewCampaignHtml("<p>Planted</p>")],
      ["sessions.signOutAllUsers", () => m.sessions.signOutAllUsers()],
      ["subscribers.getSubscriberCountForFilter", () => m.subscribers.getSubscriberCountForFilter()],
      ["subscribers.previewBulkSubscribers", () => m.subscribers.previewBulkSubscribers("planted@example.test")],
      ["subscribers.createBulkSubscribers", () => m.subscribers.createBulkSubscribers(`planted-${TAG}@example.test`, true)],
    ];
    const anyone: Attack[] = [
      ["session.heartbeat", () => m.session.heartbeat()],
      ["gmail.startGmailConnect", () => m.gmail.startGmailConnect("/dashboard")],
      ["gmail.disconnectGmail", () => m.gmail.disconnectGmail()],
      ["queue.joinLeadQueue", () => m.queue.joinLeadQueue()],
      ["queue.leaveLeadQueue", () => m.queue.leaveLeadQueue()],
      ["queue.getMyLeadOffer", () => m.queue.getMyLeadOffer()],
      ["leads.findDuplicateContact", async () => m.leads.findDuplicateContact((await prisma.contact.findUniqueOrThrow({ where: { id: v.contact } })).primaryPhone!, undefined)],
      ["notifications.fetchMyNotifications", () => m.notifications.fetchMyNotifications()],
      ["notifications.markAllNotificationsRead", () => m.notifications.markAllNotificationsRead()],
      ["enrollAll.previewEnrollAllContacts", () => m.all.previewEnrollAllContacts({ sequenceId: v.sequence })],
      ["byStatus.previewEnrollByStatus", () => m.byStatus.previewEnrollByStatus({ sequenceId: v.sequence, statuses: ["QUOTED"] } as never)],
      ["stepContent.analyzeSequenceStepDraft", () => m.stepContent.analyzeSequenceStepDraft({ subject: "x", body: "x" } as never)],
      ["stepContent.previewSequenceStepEmail", () => m.stepContent.previewSequenceStepEmail({ subject: "x", body: "x" } as never)],
      ["sequences.createSequence", () => m.sequences.createSequence({ name: "Planted by nobody" } as never)],
      ["tasks.processDueTaskNotifications", () => m.tasks.processDueTaskNotifications()],
      ["reference.listTaskEligibleAgents", () => m.reference.listTaskEligibleAgents(HOME)],
      ["reference.listLeadEligibleAgents", () => m.reference.listLeadEligibleAgents(HOME)],
    ];
    return { anyone, staffOnly };
  }

  /** What could be created or altered without naming a record. */
  const totals = async () =>
    JSON.stringify([
      await prisma.account.findMany({ where: { companyId: HOME }, orderBy: { id: "asc" } }),
      await prisma.company.findUnique({ where: { id: HOME } }),
      await prisma.contact.count({ where: { companyId: HOME } }),
      await prisma.subscriber.count({ where: { companyId: HOME } }),
      await prisma.marketingCampaign.count({ where: { companyId: HOME } }),
      await prisma.sequence.count(),
      await prisma.leadQueueEntry.count(),
      await prisma.notification.findMany({ where: { accountId: actors.Colleague.id }, orderBy: { id: "asc" } }),
    ]);

  it.each(["Anonymous", "Agent"])("%s gets nothing from the actions that create, list or administer", async (who) => {
    await seed();
    const { anyone, staffOnly } = await otherRequests();
    const list = who === "Anonymous" ? [...anyone, ...staffOnly] : staffOnly;
    const effects: string[] = [];
    let before = await totals();
    for (const [name, call] of list) {
      currentActor = actors[who] ?? null;
      const sentBefore = outbound.length;
      let answer: unknown;
      let refusal = "";
      try {
        answer = await call();
      } catch (error) {
        refusal = (error as Error).name;
      }
      const after = await totals();
      const text = JSON.stringify(answer ?? null);
      const took = [after !== before && "changed", (leaks(answer) || text.includes(TAG)) && "returned", outbound.length !== sentBefore && "sent", NOT_AUTHORIZATION.has(refusal) && `stopped by ${refusal}`].filter(Boolean);
      if (took.length) effects.push(`${name}: ${took.join("+")}`);
      before = after;
    }
    expect(effects).toEqual([]);
  }, 120_000);

  // The same requests succeed for the people who may make them, so a refusal above is not a broken fixture.
  it("control: the owner can read and change the same records, and the snapshot notices", async () => {
    await seed();
    currentActor = actors.Colleague;
    const leads = await import("../leads");
    const tasks = await import("../tasks");
    const quotes = await import("../quotes");
    const activity = await import("../activity");
    const sequences = await import("../sequences");
    const { globalSearch } = await import("../../queries/global-search");
    const before = await snapshot();
    for (const read of [await activity.loadMoreActivities({ leadId: v.lead, cursor: v.activity }), await globalSearch(SECRET), await tasks.searchLeadsForTaskLinkAction(SECRET), await leads.searchContactsForReferralAction(SECRET)]) {
      expect(JSON.stringify(read)).toContain(SECRET);
    }
    await leads.addNote({ leadId: v.lead, body: "the owner's note" });
    await leads.updateNote(v.contactNote, "edited by the owner", {});
    await tasks.toggleTask(v.task);
    await quotes.updateQuoteInternalNotes(v.draft, { internalNotes: "owner" });
    await sequences.updateStep(v.step, { body: "owner edit" });
    await leads.createLead({ ...leadInput(v.contact), phone: "+12125550144" });
    expect(await snapshot()).not.toBe(before);
  });
});
