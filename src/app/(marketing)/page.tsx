import Link from "next/link";
import type { Metadata } from "next";
import { marketingMetadata, softwareJsonLd, SITE_DESCRIPTION } from "@/lib/marketing/seo";
import { JsonLd } from "@/components/marketing/json-ld";
import { redirect } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { getCurrentAccount } from "@/lib/dev-session";
import { PRODUCT_NAME } from "@/lib/company-config";
import { MARKETING_FEATURES } from "@/lib/marketing/features-data";
import { MockLeadsPanel, MockQuotePanel, MockDashboardPanel } from "@/components/marketing/mock-crm-panel";
import { Reveal } from "@/components/marketing/reveal";
import { ButtonLink, Container, CtaBand, FeatureCard, InkPanel, PageHero, Section, SectionHeading, TrustBar } from "@/components/marketing/public-ui";
import { WorkflowRail } from "@/components/marketing/workflow";

export const metadata: Metadata = marketingMetadata({
  title: `${PRODUCT_NAME} — CRM for Travel Agencies`,
  description: SITE_DESCRIPTION,
  path: "/",
});

// Who uses it: stated on the About page ("the agents who handle leads and build quotes, the staff who track ticketing and bookings, and the
// managers and administrators who need an accurate view of what is happening across the team").
const WHO_IT_IS_FOR = [
  { title: "Agents", body: "Handle leads, build fare quotes and follow up with customers from one workspace." },
  { title: "Booking staff", body: "Track ticketing and bookings, with each booking's status following real ticketing events." },
  { title: "Managers and administrators", body: "See an accurate view of what is happening across the team. What each person can see and do depends on their role." },
];

// Real bug/routing conflict found and fixed: this route used to be a bare
// `redirect("/dashboard")` (src/app/page.tsx, now replaced by this file),
// with "/" itself gated by src/proxy.ts's matcher — meaning an
// unauthenticated visitor to the bare domain was sent straight to /login
// with no public page ever reachable. Making "/" a real public marketing
// homepage requires removing "/" from proxy.ts's matcher (done) and having
// this page perform its own auth check instead — the exact same pattern
// /login already uses (redirect signed-in visitors to /dashboard; render
// the public page otherwise) — so a signed-in CRM user typing the bare
// domain keeps landing on their dashboard exactly as before.
export default async function HomePage() {
  const current = await getCurrentAccount();
  if (current) {
    redirect("/dashboard");
  }

  return (
    <>
      <JsonLd data={softwareJsonLd()} />

      <PageHero
        size="home"
        eyebrow="CRM for travel agencies"
        title="One CRM for every lead, quote, and booking"
        lede={`${PRODUCT_NAME} is a CRM built for travel agencies to manage leads, build quotes, track bookings, and communicate with customers — all in one place.`}
        actions={
          <>
            <ButtonLink href="/contact" arrow>
              Get in Touch
            </ButtonLink>
            <ButtonLink href="/login" variant="onDark">
              Client Login
            </ButtonLink>
          </>
        }
        aside={<WorkflowRail />}
      />

      <TrustBar />
      <Container>
        <p className="mt-4 text-sm text-pub-muted">
          How access and customer data are protected is described on the{" "}
          <Link href="/security" className="font-medium text-pub-accent underline underline-offset-4">
            Security
          </Link>{" "}
          page.
        </p>
      </Container>

      {/* Capabilities */}
      <Section labelledBy="capabilities">
        <Container>
          <Reveal>
            <SectionHeading id="capabilities" eyebrow="Capabilities" title="Everything your team needs" lede="Built around how a travel agency actually works." />
          </Reveal>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {MARKETING_FEATURES.map((feature, i) => (
              <Reveal key={feature.slug} delayMs={Math.min((i % 3) * 70, 210)} className="h-full">
                <FeatureCard feature={feature} index={i} />
              </Reveal>
            ))}
            <Reveal className="sm:col-span-2 lg:col-span-2" delayMs={140}>
              <InkPanel id="home-workflow-cta" title="Have a question about a specific workflow?" className="flex h-full flex-col items-start justify-center">
                <p className="max-w-md text-pub-on-dark-muted">Every message is reviewed by a member of the {PRODUCT_NAME} team.</p>
                <ButtonLink href="/contact" arrow className="mt-5">
                  Get in Touch
                </ButtonLink>
              </InkPanel>
            </Reveal>
          </div>
        </Container>
      </Section>

      {/* Product preview */}
      <Section tone="navy" labelledBy="pipeline">
        <Container>
          <Reveal className="grid items-center gap-12 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16">
            <div>
              <p className="flex items-center gap-3 font-display text-xs font-semibold uppercase tracking-[0.2em] text-pub-teal">
                <span aria-hidden className="h-px w-7 bg-pub-gold" />
                The dashboard
              </p>
              <h2 id="pipeline" className="mt-3 font-display text-[clamp(1.75rem,3.6vw,2.5rem)] font-semibold leading-[1.1] tracking-tight text-white text-balance">
                See the whole pipeline at a glance
              </h2>
              <p className="mt-4 text-pretty text-lg leading-relaxed text-pub-on-dark-muted">
                The dashboard gives agents and managers a real-time view of leads, quotes, and bookings — while every individual lead keeps a complete, ordered
                history of what&apos;s happened so far.
              </p>
              <ul className="mt-7 space-y-3">
                {["Automatic lead distribution to available agents", "Branded, secure customer-facing quote pages", "Booking status that updates with real ticketing events"].map((item) => (
                  <li key={item} className="flex items-start gap-3 text-[15px] text-white">
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-pub-teal" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-4">
              <MockDashboardPanel />
              <MockLeadsPanel />
            </div>
          </Reveal>
        </Container>
      </Section>

      {/* Who it is for */}
      <Section tone="paper" labelledBy="who-for">
        <Container>
          <Reveal>
            <SectionHeading id="who-for" eyebrow="Your team" title="Built for everyone who touches a booking" lede="One shared record, with each role seeing what its permissions allow." />
          </Reveal>
          <ul className="mt-10 grid gap-5 md:grid-cols-3">
            {WHO_IT_IS_FOR.map((item, i) => (
              <li key={item.title}>
                <Reveal delayMs={i * 80} className="h-full">
                  <div className="h-full rounded-md border border-l-4 border-pub-line border-l-pub-teal bg-pub-surface p-6">
                    <h3 className="font-display text-xl font-semibold text-pub-text">{item.title}</h3>
                    <p className="mt-2 text-[15px] leading-relaxed text-pub-muted">{item.body}</p>
                  </div>
                </Reveal>
              </li>
            ))}
          </ul>
        </Container>
      </Section>

      {/* Quote preview */}
      <Section labelledBy="ready">
        <Container>
          <Reveal className="grid items-center gap-12 lg:grid-cols-2 lg:gap-16">
            <div className="order-2 lg:order-1">
              <MockQuotePanel />
            </div>
            <div className="order-1 lg:order-2">
              <SectionHeading
                id="ready"
                eyebrow="Quotes"
                title="Ready when your customer is"
                lede="Quotes go out branded and ready to act on — customers review and continue to booking without ever needing a CRM login."
              />
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <ButtonLink href="/features/quotes" variant="ink" arrow>
                  How quotes work
                </ButtonLink>
                <ButtonLink href="/contact" variant="onLight">
                  Get in Touch
                </ButtonLink>
              </div>
            </div>
          </Reveal>
        </Container>
      </Section>

      <CtaBand headingId="home-cta" title="Talk to the Compass Tools team" body="Ask about a demo, a feature, technical support, or billing. A member of the team reviews every message." secondary={{ href: "/features", label: "Explore features" }} />
    </>
  );
}
