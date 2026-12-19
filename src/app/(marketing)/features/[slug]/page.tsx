import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { PRODUCT_NAME } from "@/lib/company-config";
import { FEATURE_FLOW, MARKETING_FEATURES, getFeatureBySlug } from "@/lib/marketing/features-data";
import { MockLeadsPanel, MockQuotePanel, MockDashboardPanel, MockBookingPanel, MockEmailPanel } from "@/components/marketing/mock-crm-panel";
import { Reveal } from "@/components/marketing/reveal";
import { JsonLd } from "@/components/marketing/json-ld";
import { ButtonLink, Container, CtaBand, InkPanel, PageHero, Section, SectionHeading } from "@/components/marketing/public-ui";
import { FlowStrip } from "@/components/marketing/workflow";
import { marketingMetadata, breadcrumbJsonLd } from "@/lib/marketing/seo";

// One dynamic route rendering all seven /features/<slug> pages from a
// single typed data source (src/lib/marketing/features-data.ts) rather
// than seven near-duplicate page files — produces the exact URLs
// requested (/features/leads, /features/quotes, etc.) while keeping the
// actual page markup in one place. generateStaticParams pre-renders every
// known slug at build time; an unknown slug still correctly 404s via
// notFound() below rather than crashing.
export function generateStaticParams() {
  return MARKETING_FEATURES.map((f) => ({ slug: f.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const feature = getFeatureBySlug(slug);
  if (!feature) return {};
  return marketingMetadata({ title: `${feature.seoTitle} — ${PRODUCT_NAME}`, description: feature.metaDescription, path: `/features/${feature.slug}` });
}

const MOCK_PANEL_BY_SLUG: Record<string, React.ComponentType> = {
  leads: MockLeadsPanel,
  "customer-management": MockLeadsPanel,
  quotes: MockQuotePanel,
  bookings: MockBookingPanel,
  email: MockEmailPanel,
  sequences: MockEmailPanel,
  analytics: MockDashboardPanel,
};

export default async function FeatureDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const feature = getFeatureBySlug(slug);
  if (!feature) notFound();

  const MockPanel = MOCK_PANEL_BY_SLUG[feature.slug] ?? MockDashboardPanel;
  const flowStep = FEATURE_FLOW.find((item) => item.slug === feature.slug);

  return (
    <>
      <JsonLd data={breadcrumbJsonLd([{ name: PRODUCT_NAME, path: "/" }, { name: "Features", path: "/features" }, { name: feature.navLabel, path: `/features/${feature.slug}` }])} />
      <PageHero
        trail={[{ label: "Home", href: "/" }, { label: "Features", href: "/features" }, { label: feature.navLabel }]}
        title={feature.headline}
        lede={feature.description}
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
        aside={<MockPanel />}
      />

      {/* The problem, and where this sits in the workflow */}
      <Section labelledBy="problem" className="pb-8 sm:pb-12">
        <Container>
          <Reveal className="grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
            <div>
              <h2 id="problem" className="flex items-center gap-3 font-display text-xs font-semibold uppercase tracking-[0.2em] text-pub-accent">
                <span aria-hidden className="h-px w-7 shrink-0 bg-pub-gold" />
                The problem it addresses
              </h2>
              <p className="mt-3 font-display text-[clamp(1.5rem,3vw,2rem)] font-semibold leading-tight tracking-tight text-pub-text text-balance">{feature.problem}</p>
            </div>
            <div>
              <h2 className="font-display text-lg font-semibold text-pub-text">Where it fits in the workflow</h2>
              <p className="mt-2 text-[15px] leading-relaxed text-pub-muted">
                {flowStep ? (
                  <>
                    This is the <strong className="font-semibold text-pub-text">{flowStep.step.toLowerCase()}</strong> stage. {flowStep.body}
                  </>
                ) : (
                  <>It supports every stage of the workflow below rather than sitting at a single step.</>
                )}
              </p>
              <div className="mt-5">
                <FlowStrip activeSlug={feature.slug} />
              </div>
            </div>
          </Reveal>
        </Container>
      </Section>

      <Section className="pt-8 sm:pt-12" labelledBy="whats-included">
        <Container>
          <Reveal>
            <h2 id="whats-included" className="font-display text-2xl font-semibold tracking-tight text-pub-text">
              What&apos;s included
            </h2>
            <ul className="mt-6 grid gap-3 sm:grid-cols-2">
              {feature.bullets.map((bullet) => (
                <li key={bullet} className="flex items-start gap-3 rounded-sm border border-l-[3px] border-pub-line border-l-pub-teal bg-pub-surface px-5 py-4 text-[15px] text-pub-text">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-pub-accent" aria-hidden />
                  {bullet}
                </li>
              ))}
            </ul>
          </Reveal>
        </Container>
      </Section>

      <Section tone="paper" labelledBy="how-it-works">
        <Container>
          <div className="grid gap-12 lg:grid-cols-[1.25fr_0.75fr] lg:gap-16">
            <Reveal>
              <SectionHeading id="how-it-works" eyebrow="Step by step" title="How it works" />
              <ol className="mt-8">
                {feature.steps.map((step, index) => (
                  <li key={step.title} className="relative grid grid-cols-[40px_1fr] gap-5 pb-8 last:pb-0">
                    {index < feature.steps.length - 1 && <span aria-hidden className="absolute bottom-0 left-[19.5px] top-10 w-px bg-pub-line" />}
                    <span aria-hidden className="relative z-10 flex h-10 w-10 items-center justify-center rounded-full border-[1.5px] border-pub-teal bg-pub-surface font-display text-sm font-bold text-pub-accent">
                      {index + 1}
                    </span>
                    <div>
                      <h3 className="font-display text-xl font-semibold text-pub-text">{step.title}</h3>
                      <p className="mt-1.5 text-[15px] leading-relaxed text-pub-muted">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </Reveal>
            <Reveal delayMs={100}>
              <InkPanel id="in-your-hands" title="What stays in your hands">
                <ul className="space-y-3.5">
                  {feature.inControl.map((item) => (
                    <li key={item} className="flex items-start gap-3 text-[15px] leading-relaxed text-pub-on-dark">
                      <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rotate-45 bg-pub-teal" />
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="mt-6 border-t border-pub-on-dark-line pt-5 text-sm leading-relaxed text-pub-on-dark-muted">
                  How access and customer data are protected is described on the{" "}
                  <Link href="/security" className="font-medium text-pub-teal underline underline-offset-4">
                    Security
                  </Link>{" "}
                  and{" "}
                  <Link href="/privacy" className="font-medium text-pub-teal underline underline-offset-4">
                    Privacy Policy
                  </Link>{" "}
                  pages.
                </p>
              </InkPanel>
            </Reveal>
          </div>
        </Container>
      </Section>

      <Section labelledBy="related-features">
        <Container>
          <Reveal>
            <SectionHeading id="related-features" eyebrow="Keep exploring" title="Related features" />
            <ul className="mt-8 grid gap-5 md:grid-cols-3">
              {feature.related
                .map((relatedSlug) => getFeatureBySlug(relatedSlug))
                .filter((f): f is NonNullable<typeof f> => !!f)
                .map((f) => (
                  <li key={f.slug}>
                    <Link href={`/features/${f.slug}`} className="pub-card group flex h-full flex-col rounded-md border border-t-[3px] border-pub-line border-t-pub-teal bg-pub-surface p-5">
                      <span className="font-display text-lg font-semibold text-pub-text">{f.navLabel}</span>
                      <span className="mt-1.5 flex-1 text-sm leading-relaxed text-pub-muted">{f.summary}</span>
                      <span className="mt-4 inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-semibold uppercase tracking-[0.1em] text-pub-accent">
                        Read more <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
            </ul>
            <p className="mt-10 max-w-3xl text-sm leading-relaxed text-pub-muted">
              See every capability on the{" "}
              <Link href="/features" className="font-medium text-pub-accent underline underline-offset-4">
                features overview
              </Link>
              , learn{" "}
              <Link href="/about" className="font-medium text-pub-accent underline underline-offset-4">
                about {PRODUCT_NAME}
              </Link>
              , or{" "}
              <Link href="/contact" className="font-medium text-pub-accent underline underline-offset-4">
                get in touch
              </Link>{" "}
              with a question.
            </p>
          </Reveal>
        </Container>
      </Section>

      <CtaBand headingId="feature-cta" title="See it in your own workflow" body="Ask for a demo, or send a question about this feature." secondary={{ href: "/features", label: "All features" }} />
    </>
  );
}
