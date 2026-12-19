import Link from "next/link";
import type { Metadata } from "next";
import { marketingMetadata, breadcrumbJsonLd } from "@/lib/marketing/seo";
import { JsonLd } from "@/components/marketing/json-ld";
import { ArrowRight } from "lucide-react";
import { PRODUCT_NAME } from "@/lib/company-config";
import { FEATURE_FLOW, MARKETING_FEATURES, getFeatureBySlug } from "@/lib/marketing/features-data";
import { Button } from "@/components/ui/button";
import { Reveal } from "@/components/marketing/reveal";

export const metadata: Metadata = marketingMetadata({
  title: `Features — ${PRODUCT_NAME}`,
  description: "Explore Compass Tools: lead management, quotes, bookings, customer management, email, follow-up automation, and sales visibility.",
  path: "/features",
});

export default function FeaturesPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
      <JsonLd data={breadcrumbJsonLd([{ name: PRODUCT_NAME, path: "/" }, { name: "Features", path: "/features" }])} />
      <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500 mx-auto max-w-2xl text-center">
        <h1 className="text-4xl font-semibold tracking-tight text-balance text-foreground">Built for how travel agencies work</h1>
        <p className="mt-4 text-pretty text-muted-foreground">
          Every capability below is part of the same CRM your team already uses — nothing here is a separate product
          or add-on.
        </p>
      </div>

      <div className="mt-14 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {MARKETING_FEATURES.map((feature, i) => (
          <Reveal key={feature.slug} delayMs={Math.min(i * 60, 240)}>
            <Link
              href={`/features/${feature.slug}`}
              className="group flex h-full flex-col rounded-xl border bg-background p-6 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-md"
            >
              <feature.icon className="h-6 w-6 text-[#1c3a5e] dark:text-[#d4a24e]" aria-hidden />
              <h2 className="mt-4 text-base font-semibold text-foreground">{feature.navLabel}</h2>
              <p className="mt-2 flex-1 text-sm text-muted-foreground">{feature.summary}</p>
              <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-foreground">
                Learn more <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
              </span>
            </Link>
          </Reveal>
        ))}
      </div>

      <section aria-labelledby="how-it-fits" className="mt-20">
        <h2 id="how-it-fits" className="text-2xl font-semibold tracking-tight text-foreground">From first inquiry to a confirmed booking</h2>
        <p className="mt-3 max-w-3xl text-pretty text-muted-foreground">
          The features above are stages of one workflow. A lead becomes a quote, a signed quote becomes a booking, and every step is recorded on the same customer
          record, so the next agent who opens it sees the whole history.
        </p>
        <ol className="mt-8 grid gap-4 md:grid-cols-5">
          {FEATURE_FLOW.map((item, index) => {
            const feature = getFeatureBySlug(item.slug);
            return (
              <li key={item.slug} className="flex flex-col rounded-xl border bg-background p-5 shadow-sm">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Step {index + 1}</span>
                <h3 className="mt-1 text-base font-semibold text-foreground">{item.step}</h3>
                <p className="mt-2 flex-1 text-sm text-muted-foreground">{item.body}</p>
                <Link href={`/features/${item.slug}`} className="mt-3 text-sm font-medium text-foreground underline underline-offset-4">
                  {feature?.navLabel ?? item.step}
                </Link>
              </li>
            );
          })}
        </ol>
        <p className="mt-6 max-w-3xl text-sm text-muted-foreground">
          Behind every stage, <Link href="/features/customer-management" className="font-medium text-foreground underline underline-offset-4">customer management</Link> keeps one
          record per person, and <Link href="/features/email" className="font-medium text-foreground underline underline-offset-4">email</Link> sends each message from the
          agent&apos;s own Gmail account and logs it. How access and customer data are protected is described on the{" "}
          <Link href="/security" className="font-medium text-foreground underline underline-offset-4">Security</Link> page.
        </p>
      </section>

      <Reveal className="mt-16 flex flex-col items-center gap-4 rounded-2xl border bg-muted/20 px-6 py-10 text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">Have a question about a specific workflow?</h2>
        <Button asChild size="lg">
          <Link href="/contact">Get in Touch</Link>
        </Button>
      </Reveal>
    </div>
  );
}
