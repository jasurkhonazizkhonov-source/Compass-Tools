import type { Metadata } from "next";
import { marketingMetadata } from "@/lib/marketing/seo";
import { ShieldCheck, Lock, KeyRound, Server } from "lucide-react";
import { PRODUCT_NAME } from "@/lib/company-config";
import { Reveal } from "@/components/marketing/reveal";
import { Container, CtaBand, PageHero, Section } from "@/components/marketing/public-ui";

export const metadata: Metadata = marketingMetadata({
  title: `Security — ${PRODUCT_NAME}`,
  description: "How Compass Tools protects account access and customer data: server-verified Google sign-in, encrypted credentials, role-based access and encrypted card data.",
  path: "/security",
});

// Factual descriptions only — every statement below reflects an actual,
// verified implementation detail of this CRM (server-side Google identity
// verification, encrypted OAuth tokens, server-enforced role checks, no
// raw payment card storage). Deliberately does NOT claim any third-party
// certification, compliance framework, or uptime guarantee that has not
// been independently verified — see this page's own content rules.
const PRACTICES = [
  {
    icon: ShieldCheck,
    title: "Verified sign-in",
    body: "Access requires signing in with Google. Every credential is verified server-side before a session is ever created — client-supplied identity is never trusted on its own.",
  },
  {
    icon: KeyRound,
    title: "Encrypted credentials",
    body: "OAuth refresh tokens used to send email are stored encrypted, never in plain text, and are never exposed to the browser or logged.",
  },
  {
    icon: Lock,
    title: "Role-based access",
    body: "What a team member can see and do is determined server-side by their assigned role — never by anything the browser sends. Admin-only areas are enforced on every request, not just hidden from navigation.",
  },
  {
    icon: Server,
    title: "Encrypted card data",
    body: "A card number entered on a booking form is encrypted before it is stored, never kept as raw card data, and can be revealed only by explicitly authorized staff — each reveal is logged. The card's security code is held encrypted only until the manual charge is recorded and never longer than 24 hours after the booking form is signed. Booking forms are served over HTTPS in production.",
  },
];

export default function SecurityPage() {
  return (
    <>
      <PageHero
        trail={[{ label: "Home", href: "/" }, { label: "Security" }]}
        title={`How ${PRODUCT_NAME} protects access and customer information`}
        lede={`A practical summary of how ${PRODUCT_NAME} protects account access and customer information.`}
      />

      <Section className="py-12 sm:py-20">
        <Container>
          <ul className="grid gap-5 md:grid-cols-2">
            {PRACTICES.map(({ icon: Icon, title, body }, i) => (
              <li key={title}>
                <Reveal delayMs={Math.min((i % 2) * 80, 160)} className="h-full">
                  <div className="pub-card h-full rounded-md border border-l-4 border-pub-line border-l-pub-teal bg-pub-surface p-6 sm:p-8">
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 items-center justify-center rounded-sm bg-pub-ink">
                        <Icon className="h-5 w-5 text-pub-teal" aria-hidden />
                      </span>
                      <h2 className="font-display text-2xl font-semibold tracking-tight text-pub-text">{title}</h2>
                    </div>
                    <p className="mt-4 text-[16px] leading-[1.7] text-pub-muted">{body}</p>
                  </div>
                </Reveal>
              </li>
            ))}
          </ul>
          <p className="mt-8 rounded-sm border border-pub-gold bg-pub-gold/10 px-5 py-4 text-[15px] leading-relaxed text-pub-text">
            This page describes how the system is actually built — it does not claim any third-party certification.
          </p>
        </Container>
      </Section>

      <CtaBand headingId="security-cta" title="Questions about a specific security practice?" />
    </>
  );
}
