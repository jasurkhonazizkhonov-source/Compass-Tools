import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2 } from "lucide-react";
import { PRODUCT_NAME } from "@/lib/company-config";
import { MARKETING_FEATURES, getFeatureBySlug } from "@/lib/marketing/features-data";
import { Button } from "@/components/ui/button";
import { MockLeadsPanel, MockQuotePanel, MockDashboardPanel, MockBookingPanel, MockEmailPanel } from "@/components/marketing/mock-crm-panel";
import { Reveal } from "@/components/marketing/reveal";
import { JsonLd } from "@/components/marketing/json-ld";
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
  const Icon = feature.icon;

  return (
    <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
      <JsonLd data={breadcrumbJsonLd([{ name: PRODUCT_NAME, path: "/" }, { name: "Features", path: "/features" }, { name: feature.navLabel, path: `/features/${feature.slug}` }])} />
      <Link
        href="/features"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All features
      </Link>

      <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500 mt-8 grid items-center gap-10 lg:grid-cols-2">
        <div>
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#12233a]">
            <Icon className="h-5 w-5 text-white" aria-hidden />
          </div>
          <h1 className="mt-5 text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">{feature.headline}</h1>
          <p className="mt-4 text-pretty text-muted-foreground">{feature.description}</p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Button asChild size="lg" className="group/cta gap-2">
              <Link href="/contact">
                Get in Touch <ArrowRight className="h-4 w-4 transition-transform group-hover/cta:translate-x-0.5" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link href="/login">Client Login</Link>
            </Button>
          </div>
        </div>
        <MockPanel />
      </div>

      <Reveal className="mt-16 rounded-2xl border bg-muted/20 p-8">
        <h2 className="text-lg font-semibold text-foreground">What&apos;s included</h2>
        <ul className="mt-5 grid gap-3 sm:grid-cols-2">
          {feature.bullets.map((bullet) => (
            <li key={bullet} className="flex items-start gap-2 text-sm text-foreground">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              {bullet}
            </li>
          ))}
        </ul>
      </Reveal>

      <section aria-labelledby="how-it-works" className="mt-16">
        <h2 id="how-it-works" className="text-xl font-semibold tracking-tight text-foreground">How it works</h2>
        <ol className="mt-6 grid gap-6 md:grid-cols-3">
          {feature.steps.map((step, index) => (
            <li key={step.title} className="rounded-xl border bg-background p-6 shadow-sm">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#12233a] text-xs font-semibold text-white" aria-hidden>
                {index + 1}
              </span>
              <h3 className="mt-4 text-base font-semibold text-foreground">{step.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="in-your-hands" className="mt-16 rounded-2xl border bg-muted/20 p-8">
        <h2 id="in-your-hands" className="text-lg font-semibold text-foreground">What stays in your hands</h2>
        <ul className="mt-5 space-y-3">
          {feature.inControl.map((item) => (
            <li key={item} className="flex items-start gap-2 text-sm text-foreground">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              {item}
            </li>
          ))}
        </ul>
        <p className="mt-6 text-sm text-muted-foreground">
          How access and customer data are protected is described on the{" "}
          <Link href="/security" className="font-medium text-foreground underline underline-offset-4">Security</Link> and{" "}
          <Link href="/privacy" className="font-medium text-foreground underline underline-offset-4">Privacy Policy</Link> pages.
        </p>
      </section>

      <section aria-labelledby="related-features" className="mt-16 border-t pt-10">
        <h2 id="related-features" className="text-lg font-semibold text-foreground">Related features</h2>
        <ul className="mt-5 grid gap-4 md:grid-cols-3">
          {feature.related
            .map((slug) => getFeatureBySlug(slug))
            .filter((f): f is NonNullable<typeof f> => !!f)
            .map((f) => (
              <li key={f.slug}>
                <Link href={`/features/${f.slug}`} className="group flex h-full flex-col rounded-xl border bg-background p-5 transition-colors hover:border-foreground/20">
                  <span className="text-sm font-semibold text-foreground">{f.navLabel}</span>
                  <span className="mt-1 flex-1 text-sm text-muted-foreground">{f.summary}</span>
                  <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-foreground">
                    Read more <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
        </ul>
        <p className="mt-8 text-sm text-muted-foreground">
          See every capability on the <Link href="/features" className="font-medium text-foreground underline underline-offset-4">features overview</Link>, learn{" "}
          <Link href="/about" className="font-medium text-foreground underline underline-offset-4">about {PRODUCT_NAME}</Link>, or{" "}
          <Link href="/contact" className="font-medium text-foreground underline underline-offset-4">get in touch</Link> with a question.
        </p>
      </section>
    </div>
  );
}
