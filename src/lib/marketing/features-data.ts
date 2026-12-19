import type { LucideIcon } from "lucide-react";
import { Users2, FileText, PlaneTakeoff, Contact2, Mail, Repeat2, BarChart3 } from "lucide-react";

// Single source of truth for the /features overview page and every
// /features/[slug] detail page — one typed data array instead of seven
// near-duplicate page files. Every capability listed here maps to a real,
// existing part of the Compass Tools CRM (verified against the actual
// implementation before writing this copy) — nothing here is aspirational
// or planned-but-unbuilt. No customer numbers, ratings, prices, guarantees
// or integrations are claimed: add one only when the product really has it.
export type FeatureStep = { title: string; body: string };

export type MarketingFeature = {
  slug: string;
  navLabel: string;
  /** The page's <title> before the " — Compass Tools" suffix: says what the page covers, unique per page. */
  seoTitle: string;
  headline: string;
  summary: string;
  /** The page's <meta name="description">: one sentence of 110 to 160 characters, different from `summary` (which is the short card text used on other pages) and from every other page's. */
  metaDescription: string;
  description: string;
  icon: LucideIcon;
  bullets: string[];
  /** "The problem it addresses": one plain sentence about the everyday problem, with no product claim in it. */
  problem: string;
  /** "How it works": three short, ordered steps that describe what the product really does. */
  steps: FeatureStep[];
  /** "What stays in your hands": honest limits and controls, stated plainly. */
  inControl: string[];
  /** Slugs of the three most closely related pages (each must exist; a test checks this). */
  related: string[];
};

export const MARKETING_FEATURES: MarketingFeature[] = [
  {
    slug: "leads",
    problem: "When inquiries arrive from several places, it is easy for one to wait unanswered, and it is not always clear who owns it.",
    navLabel: "Lead Management",
    seoTitle: "Lead Management for Travel Agencies",
    headline: "Every inquiry, tracked from first contact to first quote",
    summary: "Capture leads from your website or enter them manually, then route them to the right agent automatically.",
    metaDescription: "Website flight requests are offered to agents in fair rotation, then tracked from New to Booked with notes, tasks and one activity timeline.",
    description:
      "New flight requests from your website arrive in the CRM automatically and enter a fair distribution queue, so the next available agent gets the next lead — no manual assignment, no leads sitting untouched. Agents can pause and resume accepting leads, and the queue remembers their place. Every lead keeps a full activity timeline: status changes, notes, tasks, and every quote built from it.",
    icon: Users2,
    bullets: [
      "Automatic distribution to available agents, in fair rotation",
      "Website flight requests flow in without manual data entry",
      "Full activity history — notes, tasks, and status changes in one timeline",
      "Reassign a lead and its quotes follow the new owner automatically",
    ],
    steps: [
      {
        title: "A request arrives",
        body: "A flight request from your website, or a lead an agent enters by hand, is saved with its trip type, route, dates, cabin and number of travelers. Multi-city trips keep every leg.",
      },
      {
        title: "It reaches an agent",
        body: "Website leads are offered to the next available agent in rotation, who accepts them into their own list. An agent can pause incoming offers and resume later without losing their place.",
      },
      {
        title: "It is worked to a result",
        body: "Each lead moves through clear statuses, from New and Attempting to Contact to Quoted and Booked, or is closed with a reason such as No Response or Booked Elsewhere. Notes and tasks sit on the same timeline.",
      },
    ],
    inControl: [
      "Every agent decides for themselves whether they are currently accepting new leads.",
      "Access follows roles, so each person sees the leads their role allows.",
    ],
    related: ["quotes", "customer-management", "sequences"],
  },
  {
    slug: "quotes",
    problem: "Building an itinerary by hand and retyping it into an email is slow, and every retyped detail is a chance for a mistake.",
    navLabel: "Quote & Itinerary Management",
    seoTitle: "Quote and Itinerary Management",
    headline: "Build a professional fare quote in minutes",
    summary: "Paste a GDS itinerary or build one manually, then send a branded quote your customer can act on immediately.",
    metaDescription: "Paste a GDS itinerary or build one by hand, send a private branded quote link, and follow it from Sent to Booked as the customer views it and signs.",
    description:
      "The itinerary builder understands real GDS output, so agents can paste a fare and have flights, aircraft, and airline details fill in automatically. Every quote sent to a customer includes your company's own branding and a secure link — no CRM login required on their end — where they can review the itinerary and continue straight to booking.",
    icon: FileText,
    bullets: [
      "Parses pasted GDS itineraries into structured flight segments",
      "Airline logos and aircraft details shown automatically where available",
      "Branded, secure customer-facing quote pages — no login needed",
      "Quote status updates automatically as a customer views and acts on it",
    ],
    steps: [
      {
        title: "Build the itinerary",
        body: "Paste a fare copied from a GDS or enter the flights by hand. Flights, airlines and aircraft are filled in as structured segments where the data is available.",
      },
      {
        title: "Send a private link",
        body: "The customer receives a branded email with a private link to their quote. No login is needed, and the link stops working after a set period or when your team replaces it.",
      },
      {
        title: "Follow its progress",
        body: "The quote moves through Sent, Read, Viewed, Signed and Booked as the customer opens the email, chooses View Deal and completes the booking form.",
      },
    ],
    inControl: [
      "Your team chooses when a quote is sent, and can replace a link so that the old one no longer opens.",
      "Changes after booking, such as exchanges and cancellations, follow an approval step on the quote instead of happening silently.",
    ],
    related: ["leads", "bookings", "email"],
  },
  {
    slug: "customer-management",
    problem: "A customer who books more than once is easy to record twice, and notes kept in different places lose the history.",
    navLabel: "Customer Management",
    seoTitle: "Customer Records and Contact Management",
    headline: "One record per customer, not one per trip",
    summary: "Contacts hold every phone number, email address, lead, quote, and booking a customer has ever had with you.",
    metaDescription: "Every phone number, email address, lead, quote and booking sits on one contact record, and new inquiries are matched to existing customers automatically.",
    description:
      "Repeat customers are matched automatically by phone or email, so a returning traveler's new inquiry lands on their existing contact record instead of starting from scratch. Contact ownership is separate from any one lead, so reassigning a customer to a different agent carries their full history — and any open quotes — with them correctly.",
    icon: Contact2,
    bullets: [
      "Automatic duplicate matching by phone or email",
      "Full history of leads, quotes, and bookings on one record",
      "Bulk import for onboarding an existing customer list",
      "Ownership and reassignment rules that keep history intact",
    ],
    steps: [
      {
        title: "One record per person",
        body: "Each customer is a contact that can hold several phone numbers and email addresses, so one person is not split across separate records.",
      },
      {
        title: "Matches are found for you",
        body: "When a new inquiry shares a phone number or email address with an existing contact, it is attached to that contact instead of creating a duplicate.",
      },
      {
        title: "History stays together",
        body: "Leads, quotes and bookings are listed on the contact. When a customer is reassigned to another agent, that history goes with them.",
      },
    ],
    inControl: [
      "Bulk import of an existing customer list is available to Administrators and Managers.",
      "Access follows roles, so each person sees the contacts their role allows.",
    ],
    related: ["leads", "quotes", "email"],
  },
  {
    slug: "bookings",
    problem: "Once a quote is signed, the details end up in several places, and it is easy to lose track of what has been ticketed.",
    navLabel: "Booking Management",
    seoTitle: "Booking and Ticketing Status Tracking",
    headline: "From signed quote to ticketed booking",
    summary: "Track a booking's status accurately from the moment a customer signs through ticketing and confirmation.",
    metaDescription: "Customers sign a secure booking form, your team tracks ticketing from Pending to Confirmed, and airline confirmations go out only when you send them.",
    description:
      "Once a customer completes a secure booking form, the record moves through the same statuses your team already tracks manually — Signed, Booked, Charged — automatically as your team updates ticketing status. Airline confirmation numbers are sent to the customer only when your team explicitly does so, never automatically, keeping communication accurate and intentional.",
    icon: PlaneTakeoff,
    bullets: [
      "Secure customer-facing booking and signature flow",
      "Status automation tied to real ticketing events",
      "Manual, deliberate airline confirmation emails — never automatic",
      "Full record of foreign-currency pricing alongside internal reporting",
    ],
    steps: [
      {
        title: "The customer completes the form",
        body: "From the quote page the customer enters traveler details and signs electronically. The booking is created against the quote they were sent.",
      },
      {
        title: "Your team tracks ticketing",
        body: "Ticketing progress is recorded as Pending Ticketing, Ticketed or Confirmed, and the status shown on the quote follows it.",
      },
      {
        title: "Confirmation goes out when you send it",
        body: "Airline confirmation numbers are emailed to the customer only when an agent chooses to send them.",
      },
    ],
    inControl: [
      "Compass Tools records the payments your team has taken and the status of each booking. It is not a payment processor and does not itself charge customers.",
      "Airline confirmation emails are never sent automatically.",
    ],
    related: ["quotes", "email", "analytics"],
  },
  {
    slug: "email",
    problem: "Messages sent from personal inboxes leave no record that the rest of the team can see.",
    navLabel: "Email Communication",
    seoTitle: "Send Email from Your Own Gmail Account",
    headline: "Send from your own inbox, logged where your team can see it",
    summary: "Connect your Gmail account and send quotes, confirmations, and updates without leaving the CRM.",
    metaDescription: "Agents connect their own Gmail account to send quotes, confirmations and replies from the CRM, with the company logo and signature and every message logged.",
    description:
      "Agents connect their own Gmail account once, then send quote emails, booking confirmations, and customer replies directly from the CRM — every email sent from the agent's own address, with your company's logo and signature applied automatically. Every send is logged against the relevant lead, contact, or booking.",
    icon: Mail,
    bullets: [
      "Send as yourself — every email comes from the agent's own connected Gmail",
      "Company logo and signature applied automatically",
      "Every send logged against the right customer record",
      "Support for multiple customer email addresses per contact",
    ],
    steps: [
      {
        title: "Connect your Gmail account once",
        body: "Each agent signs in with Google and allows Compass Tools to send email on their behalf. Nothing is sent from a shared address.",
      },
      {
        title: "Send from the CRM",
        body: "Quotes, booking confirmations and customer messages go out from the agent's own address, with your company's logo and signature applied.",
      },
      {
        title: "Every message is recorded",
        body: "Each email is logged against the lead, contact or booking it belongs to, so the whole team can see what was sent and when.",
      },
    ],
    inControl: [
      "Email is sent only through a Gmail account that the agent has connected themselves.",
      "Detecting replies for follow-up sequences uses a separate, optional permission limited to message headers. It is never used to read the body of a message.",
    ],
    related: ["quotes", "sequences", "customer-management"],
  },
  {
    slug: "sequences",
    problem: "Follow-up depends on someone remembering to do it, and it slips when the day gets busy.",
    navLabel: "Automated Follow-Up",
    seoTitle: "Automated Email Follow-Up Sequences",
    headline: "Consistent follow-up, without a manual reminder for every lead",
    summary: "Enroll leads in a multi-step email sequence and let scheduled follow-ups send automatically.",
    metaDescription: "Write timed, multi-step follow-up emails once, enroll leads or contacts, and let each sequence stop automatically when a customer replies or unsubscribes.",
    description:
      "Build a sequence of timed follow-up emails once, then enroll individual leads or apply it in bulk. Sequences respect unsubscribe requests automatically and stop cleanly once a lead responds or converts, so customers never receive follow-up messages that no longer make sense.",
    icon: Repeat2,
    bullets: [
      "Multi-step, time-delayed email sequences",
      "Enroll leads individually or in bulk",
      "Automatic unsubscribe handling",
      "Visibility into every enrollment's current step and status",
    ],
    steps: [
      {
        title: "Write the steps",
        body: "A sequence is an ordered set of emails. Each step has its own subject, a plain-text or HTML body, and a delay before it is sent.",
      },
      {
        title: "Enroll people",
        body: "Enroll a lead or a contact one at a time, or select several and enroll them together.",
      },
      {
        title: "It stops when it should",
        body: "Remaining steps are cancelled when the customer replies or unsubscribes, and every enrollment shows its status: Active, Completed, Replied, Unsubscribed or Failed.",
      },
    ],
    inControl: [
      "Follow-ups are sent from an agent's connected Gmail account.",
      "A mailbox that has not granted the optional header permission can still send, but replies are not detected for it, and the CRM says so.",
    ],
    related: ["email", "leads", "customer-management"],
  },
  {
    slug: "analytics",
    problem: "Managers need an accurate picture of the team’s work without having to ask each agent for a status.",
    navLabel: "Sales Visibility",
    seoTitle: "Sales Board, Commissions and Dashboard",
    headline: "See performance across the team, in your own currency",
    summary: "A sales board and commission view keep everyone aligned on what's actually closing.",
    metaDescription: "A role-aware dashboard and team sales board, with commission figures limited to permitted roles and internal profit tracked in one reporting currency.",
    description:
      "A dashboard shows leads, quotes and bookings according to each person's role, and a sales board shows how the team is doing. Commission figures are limited to the roles allowed to see them. Internal profit and commission figures are always tracked in a single reporting currency, kept clearly separate from the original currency shown to customers.",
    icon: BarChart3,
    bullets: [
      "A sales board the whole team can see, with commission figures limited to the roles allowed to view them",
      "Commission tracking kept in one consistent reporting currency",
      "Dashboard overview of lead volume, status, and trends",
      "Historical data preserved even as team assignments change",
    ],
    steps: [
      {
        title: "Work is recorded as it happens",
        body: "Leads, quotes and bookings are updated as agents work, so what you see comes from the same records your team uses all day.",
      },
      {
        title: "Each role sees its own view",
        body: "The dashboard and commission pages follow role permissions, so people see what their role allows and nothing more.",
      },
      {
        title: "One reporting currency",
        body: "Internal profit and commission are tracked in a single reporting currency, separate from the currency a customer was quoted in.",
      },
    ],
    inControl: [
      "Commission figures are visible only to Administrators, Managers and Travel Agents.",
      "Reporting reflects what agents have recorded in the CRM.",
    ],
    related: ["leads", "bookings", "quotes"],
  },
];

/** How the capabilities fit together, in the order a customer meets them. Shown on the features overview; every slug must be an existing feature page (a test checks it). Only what the product does today. */
export const FEATURE_FLOW: { step: string; slug: string; body: string }[] = [
  { step: "Capture", slug: "leads", body: "A flight request from your website, or a lead an agent enters by hand, is offered to the next available agent in fair rotation." },
  { step: "Quote", slug: "quotes", body: "The agent builds the itinerary, sends a private branded quote link, and sees the quote move from Sent to Viewed as the customer acts on it." },
  { step: "Book", slug: "bookings", body: "The customer signs a secure booking form, the team tracks ticketing, and airline confirmations are emailed when an agent chooses to send them." },
  { step: "Follow up", slug: "sequences", body: "Timed follow-up emails go out from each agent's own Gmail account and stop when the customer replies or unsubscribes." },
  { step: "Review", slug: "analytics", body: "A dashboard and a team sales board show the same records, with each role seeing what its permissions allow." },
];

export function getFeatureBySlug(slug: string): MarketingFeature | undefined {
  return MARKETING_FEATURES.find((f) => f.slug === slug);
}
