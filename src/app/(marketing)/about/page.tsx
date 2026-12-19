import Link from "next/link";
import type { Metadata } from "next";
import { marketingMetadata, pageJsonLd } from "@/lib/marketing/seo";
import { JsonLd } from "@/components/marketing/json-ld";
import { MARKETING_FEATURES } from "@/lib/marketing/features-data";
import { PRODUCT_NAME } from "@/lib/company-config";
import { Reveal } from "@/components/marketing/reveal";
import { ButtonLink, Container, CtaBand, InkPanel, PageHero, Section } from "@/components/marketing/public-ui";

const ABOUT_DESCRIPTION =
  "Compass Tools is a travel-agency CRM that follows the real path from lead to quote to booking, with one workspace for agents and a clear team view for managers.";

export const metadata: Metadata = marketingMetadata({ title: `About — ${PRODUCT_NAME}`, description: ABOUT_DESCRIPTION, path: "/about" });

const LINK = "font-medium text-pub-accent underline underline-offset-4";

function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-l-4 border-pub-line border-l-pub-teal bg-pub-surface p-6 sm:p-8">
      <h2 className="font-display text-2xl font-semibold tracking-tight text-pub-text">{title}</h2>
      <div className="mt-3 space-y-4 text-[16.5px] leading-[1.75] text-pub-muted">{children}</div>
    </div>
  );
}

export default function AboutPage() {
  return (
    <>
      <JsonLd data={pageJsonLd("AboutPage", { name: `About ${PRODUCT_NAME}`, description: ABOUT_DESCRIPTION, path: "/about" })} />
      <PageHero
        trail={[{ label: "Home", href: "/" }, { label: "About" }]}
        title={`About ${PRODUCT_NAME}`}
        lede="A CRM built for travel agencies, around the way an agency actually works."
      />

      <Section tone="paper" className="py-12 sm:py-20">
        <Container className="grid items-start gap-10 lg:grid-cols-[1.35fr_0.65fr] lg:gap-14">
          <div className="space-y-5">
            <Reveal>
              <Card title={`What is ${PRODUCT_NAME}?`}>
                <p>
                  {PRODUCT_NAME} is a CRM built for travel agencies to manage leads, build fare quotes, track bookings, and stay in touch with customers every
                  day. It is built around the way a travel agency actually operates — a lead comes in, an agent builds a quote, a customer signs and books, and
                  the team follows up — rather than a generic sales pipeline adapted after the fact.
                </p>
              </Card>
            </Reveal>
            <Reveal>
              <Card title="Who is it for?">
                <p>
                  {PRODUCT_NAME} is for travel agencies: the agents who handle leads and build quotes, the staff who track ticketing and bookings, and the
                  managers and administrators who need an accurate view of what is happening across the team. What each person can see and do depends on their
                  role.
                </p>
              </Card>
            </Reveal>
            <Reveal>
              <Card title="What does it provide?">
                <p>
                  Every lead is tracked from first contact through booking, every quote reflects real GDS itinerary data, and every booking&apos;s status
                  reflects real ticketing events. The goal is straightforward: give agents one place to work, and give managers a clear, accurate view of
                  what&apos;s happening across the team.
                </p>
                <ul className="space-y-2.5 text-[15px]">
                  {MARKETING_FEATURES.map((f) => (
                    <li key={f.slug}>
                      <Link href={`/features/${f.slug}`} className={LINK}>
                        {f.navLabel}
                      </Link>{" "}
                      — {f.summary}
                    </li>
                  ))}
                </ul>
              </Card>
            </Reveal>
            <Reveal>
              <Card title={`How can I contact ${PRODUCT_NAME}?`}>
                <p>
                  Use the{" "}
                  <Link href="/contact" className={LINK}>
                    contact form
                  </Link>{" "}
                  to ask about a demo, a feature, technical support or billing. How {PRODUCT_NAME} handles information is described on the{" "}
                  <Link href="/security" className={LINK}>
                    Security
                  </Link>{" "}
                  and{" "}
                  <Link href="/privacy" className={LINK}>
                    Privacy
                  </Link>{" "}
                  pages.
                </p>
              </Card>
            </Reveal>
          </div>
          <Reveal delayMs={100} className="lg:sticky lg:top-24">
            <InkPanel id="about-contact" title={`Contact ${PRODUCT_NAME}`}>
              <p className="text-[15px] leading-relaxed text-pub-on-dark-muted">Have a question about a demo, a feature, your account, or billing? Send a message and our team will get back to you.</p>
              <ButtonLink href="/contact" arrow className="mt-5 w-full">
                Get in Touch
              </ButtonLink>
            </InkPanel>
          </Reveal>
        </Container>
      </Section>

      <CtaBand headingId="about-cta" title={`See what ${PRODUCT_NAME} covers`} body="Every capability is part of the same CRM." primary={{ href: "/features", label: "Explore features" }} secondary={{ href: "/contact", label: "Get in Touch" }} />
    </>
  );
}
