import type { Metadata } from "next";
import { marketingMetadata } from "@/lib/marketing/seo";
import { PRODUCT_NAME } from "@/lib/company-config";

export const metadata: Metadata = marketingMetadata({
  title: `Privacy Policy — ${PRODUCT_NAME}`,
  description: `How ${PRODUCT_NAME} collects, stores, and protects information, for both visitors to this website and users of the CRM.`,
  path: "/privacy",
});

export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 sm:py-20">
      <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500">
        <h1 className="text-4xl font-semibold tracking-tight text-foreground">Privacy Policy</h1>
        <p className="mt-3 text-sm text-muted-foreground">Last updated: October 2026</p>
        <p className="mt-6 text-sm leading-relaxed text-pretty text-muted-foreground">
          {PRODUCT_NAME} is a customer-relationship-management (CRM) platform built for travel agencies. This policy
          covers two separate things: (1) this public website, and (2) the {PRODUCT_NAME} application itself, used by
          the staff of the travel agencies (&quot;customers&quot;) that run their business on it.
        </p>
      </div>

      <div className="prose-sm mt-10 space-y-8 text-sm leading-relaxed text-muted-foreground [&_h2]:mb-2 [&_h2]:mt-0 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-foreground">
        <section>
          <h2>This website</h2>
          <p>
            When you submit the Contact form on this website, we collect what you provide: your name, email address,
            phone number, the topic you select, and your message. We do not require an account to submit a message,
            and this form is handled entirely separately from any individual travel agency&apos;s own customer
            inquiries (see &quot;Two separate systems&quot; below).
          </p>
        </section>
        <section>
          <h2>Two separate systems</h2>
          <p>
            {PRODUCT_NAME} is the CRM platform; travel agencies run their own, separate customer-facing websites on
            top of it. This website&apos;s own Contact form (above) is about {PRODUCT_NAME} the product — a demo, a
            feature question, support, billing. It is kept entirely separate, in its own database records and its own
            inbox visible only to {PRODUCT_NAME}&apos;s own team, from any inquiry a traveler submits to a travel
            agency&apos;s own customer-facing website. We do not combine these.
          </p>
        </section>
        <section>
          <h2>Information CRM users enter into the application</h2>
          <p>
            Travel agency staff who use {PRODUCT_NAME} enter information about their own leads, customers, quotes,
            and bookings — names, contact details, travel preferences, pricing, and (where a customer pays by card)
            payment card information. This information belongs to the travel agency; {PRODUCT_NAME} stores and
            processes it on the agency&apos;s behalf so their staff can do their jobs, and does not use it for any
            other purpose, such as marketing to those customers directly.
          </p>
        </section>
        <section>
          <h2>Payment card information</h2>
          <p>
            Where a travel agency collects a customer&apos;s card details for a booking, the card number is encrypted
            before storage using the application&apos;s own key-based encryption, and is only ever decrypted by an
            explicitly authorized staff member completing a manual charge with a supplier. The short security code
            printed on the back of the card is collected only on the booking form, is encrypted immediately, is kept
            only so an authorized administrator can complete that manual charge, and is permanently deleted as soon as
            the payment is recorded — and in every case no later than 24 hours after the customer signs the booking
            form. It is never included in emails or shown to anyone other than an administrator. We do not claim any
            particular payment-industry certification (such as PCI DSS) for this functionality.
          </p>
        </section>
        <section>
          <h2>Account sign-in (CRM staff)</h2>
          <p>
            Staff accounts sign in to the CRM with Google Sign-In. We receive the basic profile information Google
            provides (name, email address) to identify the account; we do not receive or store the Google account
            password. A staff member may separately, explicitly connect their own Gmail account — a distinct authorization
            from signing in that can be disconnected at any time. It is described in full in the next section.
          </p>
        </section>
        <section>
          <h2>Google user data (Gmail)</h2>
          <p>
            When a staff member connects their own Gmail account, Google asks them to allow up to two permissions, each shown on
            Google&apos;s own consent screen:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              <strong>Send email on your behalf</strong> — so quotes and follow-up emails the staff member chooses to send go out from
              their own Gmail address.
            </li>
            <li>
              <strong>View email message metadata</strong> (optional) — so the CRM can notice that a customer has replied to an email the
              CRM itself sent, and stop the automatic follow-ups. Only message labels and basic headers of conversations that the CRM
              started are read.
            </li>
          </ul>
          <p className="mt-2">
            The CRM does not read the content of any message or attachment, does not read the rest of the mailbox, and does not delete
            or change any email. It stores Gmail&apos;s message and conversation identifiers for the emails it sent, the time and sender
            address of a reply, and the connection&apos;s refresh token (the credential Google issues for it), which is kept encrypted. No Gmail data is sold, used for
            advertising, or used to develop, improve or train generalized artificial-intelligence or machine-learning models. The
            connection can be removed at any time from the CRM&apos;s account menu, or from the Google Account permissions page.
          </p>
          <p className="mt-2">
            {PRODUCT_NAME}&apos;s use and transfer to any other app of information received from Google APIs will adhere to the{" "}
            <a
              href="https://developers.google.com/terms/api-services-user-data-policy"
              className="underline underline-offset-4 transition-colors hover:text-foreground"
              rel="noopener noreferrer"
            >
              Google API Services User Data Policy
            </a>
            , including the Limited Use requirements.
          </p>
        </section>
        <section>
          <h2>Cookies and local storage</h2>
          <p>
            This website and the CRM application use a session cookie to keep a signed-in user logged in, and
            browser local storage to remember a visitor&apos;s light/dark theme preference. We do not use
            advertising or third-party tracking cookies.
          </p>
        </section>
        <section>
          <h2>Security measures</h2>
          <p>
            Access to customer data within the CRM is restricted by role and by which records a given staff account
            is permitted to see. Sensitive actions (such as revealing a stored card number) are logged, rate-limited,
            and require a recent sign-in. All traffic to this website and the CRM is served over HTTPS.
          </p>
        </section>
        <section>
          <h2>Service providers</h2>
          <p>
            We use Google (for sign-in and, where connected, Gmail sending), Cloudflare (for network security and
            delivery), and a hosting provider that runs the application and its PostgreSQL database to operate {PRODUCT_NAME}. We do not sell any information — from
            this website or from the CRM — to third parties.
          </p>
        </section>
        <section>
          <h2>Data retention and deletion</h2>
          <p>
            We retain information for as long as reasonably necessary to provide the service and maintain accurate
            business records. A travel agency administrator can remove a stored payment card from the CRM at any
            time. To request deletion of information you submitted through this website&apos;s Contact form, or to
            ask a question about data a travel agency has entered about you, use the contact details below.
          </p>
        </section>
        <section>
          <h2>Changes to this policy</h2>
          <p>We may update this policy from time to time. The date above reflects the most recent revision.</p>
        </section>
        <section>
          <h2>Contact</h2>
          <p>
            Questions about this policy, or a request regarding your information, can be sent through our{" "}
            <a href="/contact" className="underline underline-offset-4 transition-colors hover:text-foreground">
              Contact
            </a>{" "}
            page.
          </p>
        </section>
      </div>
    </div>
  );
}
