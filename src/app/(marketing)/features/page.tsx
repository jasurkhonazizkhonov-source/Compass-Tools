import Link from "next/link";
import type { Metadata } from "next";
import { marketingMetadata, breadcrumbJsonLd } from "@/lib/marketing/seo";
import { JsonLd } from "@/components/marketing/json-ld";
import { PRODUCT_NAME } from "@/lib/company-config";
import { MARKETING_FEATURES } from "@/lib/marketing/features-data";
import { Reveal } from "@/components/marketing/reveal";
import { ButtonLink, Container, CtaBand, FeatureCard, InkPanel, PageHero, Section, SectionHeading } from "@/components/marketing/public-ui";
import { FlowPath } from "@/components/marketing/workflow";

export const metadata: Metadata = marketingMetadata({
  title: `Features — ${PRODUCT_NAME}`,
  description: "Explore Compass Tools: lead management, quotes, bookings, customer management, email, follow-up automation, and sales visibility.",
  path: "/features",
});

export default function FeaturesPage() {
  return (
    <>
      <JsonLd data={breadcrumbJsonLd([{ name: PRODUCT_NAME, path: "/" }, { name: "Features", path: "/features" }])} />
      <PageHero
        trail={[{ label: "Home", href: "/" }, { label: "Features" }]}
        title="Built for how travel agencies work"
        lede="Every capability below is part of the same CRM your team already uses — nothing here is a separate product or add-on."
      />

      <Section labelledBy="capabilities">
        <Container>
          <Reveal>
            <SectionHeading id="capabilities" eyebrow="The capabilities" title="Seven parts of one workflow" />
          </Reveal>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {MARKETING_FEATURES.map((feature, i) => (
              <Reveal key={feature.slug} delayMs={Math.min((i % 3) * 70, 210)} className="h-full">
                <FeatureCard feature={feature} index={i} />
              </Reveal>
            ))}
            <Reveal className="sm:col-span-2 lg:col-span-2" delayMs={140}>
              <InkPanel id="features-question" title="Have a question about a specific workflow?" className="flex h-full flex-col items-start justify-center">
                <p className="max-w-md text-pub-on-dark-muted">Every message is reviewed by a member of the {PRODUCT_NAME} team.</p>
                <ButtonLink href="/contact" arrow className="mt-5">
                  Get in Touch
                </ButtonLink>
              </InkPanel>
            </Reveal>
          </div>
        </Container>
      </Section>

      <Section tone="paper" labelledBy="how-it-fits">
        <Container>
          <Reveal>
            <SectionHeading
              id="how-it-fits"
              eyebrow="One workflow"
              title="From first inquiry to a confirmed booking"
              lede="The features above are stages of one workflow. A lead becomes a quote, a signed quote becomes a booking, and every step is recorded on the same customer record, so the next agent who opens it sees the whole history."
            />
          </Reveal>
          <Reveal className="mt-12" delayMs={80}>
            <FlowPath />
          </Reveal>
          <p className="mt-10 max-w-3xl text-[15px] leading-relaxed text-pub-muted">
            Behind every stage,{" "}
            <Link href="/features/customer-management" className="font-medium text-pub-accent underline underline-offset-4">
              customer management
            </Link>{" "}
            keeps one record per person, and{" "}
            <Link href="/features/email" className="font-medium text-pub-accent underline underline-offset-4">
              email
            </Link>{" "}
            sends each message from the agent&apos;s own Gmail account and logs it. How access and customer data are protected is described on the{" "}
            <Link href="/security" className="font-medium text-pub-accent underline underline-offset-4">
              Security
            </Link>{" "}
            page.
          </p>
        </Container>
      </Section>

      <CtaBand headingId="features-cta" title="Questions about a specific feature?" body="Ask about a demo, a workflow, technical support, or billing." secondary={{ href: "/about", label: `About ${PRODUCT_NAME}` }} />
    </>
  );
}
