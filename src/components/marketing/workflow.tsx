import Link from "next/link";
import { cn } from "@/lib/utils";
import { FEATURE_FLOW, getFeatureBySlug } from "@/lib/marketing/features-data";

/*
 * Workflow illustrations. All three are plain server-rendered ordered lists: the connectors and the travelling glow are CSS, the content is
 * visible and readable with no JavaScript and with animation disabled (the glow is hidden under prefers-reduced-motion).
 */

/** The six stages shown in the homepage hero. Wording follows the product pages (see features-data.ts). */
export const HERO_WORKFLOW = [
  { title: "Lead", body: "Captured from your website or entered by hand" },
  { title: "Quote", body: "Branded, secure customer-facing quote pages" },
  { title: "Customer", body: "One record for every customer" },
  { title: "Booking", body: "Status that follows real ticketing events" },
  { title: "Communication", body: "Sent from the agent's own Gmail account" },
  { title: "Follow-up", body: "Scheduled sequences that stop when a customer replies" },
];

/** Vertical rail in the hero: numbered stages joined by a line with a slow travelling glow. */
export function WorkflowRail() {
  return (
    <div className="pub-on-ink rounded-md border border-pub-on-dark-line bg-pub-navy p-6 shadow-pub-lift sm:p-7">
      <p className="font-display text-xs font-semibold uppercase tracking-[0.2em] text-pub-on-dark-muted">The complete workflow</p>
      <ol className="mt-5">
        {HERO_WORKFLOW.map((step, i) => {
          const last = i === HERO_WORKFLOW.length - 1;
          return (
            <li key={step.title} className="relative grid grid-cols-[28px_1fr] gap-4 pb-5 last:pb-0">
              {!last && (
                <span aria-hidden className="pub-track pub-track-y absolute bottom-0 left-[13.5px] top-8 w-px bg-[#2a4468]">
                  <span className="pub-pulse" style={{ "--pub-pulse-delay": `${i * 0.7}s` } as React.CSSProperties} />
                </span>
              )}
              <span aria-hidden className="relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-[1.5px] border-pub-teal bg-pub-ink font-display text-xs font-bold text-pub-teal">
                {i + 1}
              </span>
              <div>
                <p className="font-display text-base font-semibold leading-7 text-white">{step.title}</p>
                <p className="text-sm leading-snug text-pub-on-dark-muted">{step.body}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The five stages on the features overview, joined by animated connectors. Each stage links to its page. */
export function FlowPath() {
  return (
    <ol className="grid gap-6 md:grid-cols-5 md:gap-4">
      {FEATURE_FLOW.map((item, index) => {
        const feature = getFeatureBySlug(item.slug);
        const last = index === FEATURE_FLOW.length - 1;
        return (
          <li key={item.slug} className="relative flex flex-col pl-14 md:pl-0">
            {/* mobile: vertical rail */}
            {!last && <span aria-hidden className="absolute bottom-[-1.5rem] left-[17px] top-10 w-px bg-pub-line md:hidden" />}
            <div className="absolute left-0 top-0 md:static md:flex md:items-center">
              <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-[1.5px] border-pub-teal bg-pub-surface font-display text-sm font-bold text-pub-accent">
                {index + 1}
              </span>
              {!last && (
                <span aria-hidden className="pub-track pub-track-x relative ml-2 hidden h-px flex-1 bg-pub-line md:block">
                  <span className="pub-pulse" style={{ "--pub-pulse-delay": `${index * 0.9}s` } as React.CSSProperties} />
                </span>
              )}
            </div>
            <span className="font-display text-xs font-semibold uppercase tracking-[0.18em] text-pub-muted md:mt-4">Step {index + 1}</span>
            <h3 className="mt-1 font-display text-xl font-semibold text-pub-text">{item.step}</h3>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-pub-muted">{item.body}</p>
            <Link href={`/features/${item.slug}`} className="mt-3 inline-flex min-h-11 items-center font-display text-sm font-semibold uppercase tracking-[0.1em] text-pub-accent underline-offset-4 hover:underline md:min-h-0">
              {feature?.navLabel ?? item.step}
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

/** Compact "where this fits" strip on a feature page: the five stages, the current one highlighted. */
export function FlowStrip({ activeSlug }: { activeSlug: string }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-2" aria-label="The workflow">
      {FEATURE_FLOW.map((item, i) => {
        const active = item.slug === activeSlug;
        return (
          <li key={item.slug} className="flex items-center gap-1">
            <Link
              href={`/features/${item.slug}`}
              aria-current={active ? "step" : undefined}
              className={cn(
                "inline-flex min-h-9 items-center gap-2 rounded-sm border px-3 font-display text-sm font-semibold transition-colors",
                active ? "border-pub-teal bg-pub-teal text-pub-ink" : "border-pub-line text-pub-text hover:border-pub-accent hover:text-pub-accent"
              )}
            >
              <span aria-hidden className="text-xs opacity-70">
                {i + 1}
              </span>
              {item.step}
            </Link>
            {i < FEATURE_FLOW.length - 1 && <span aria-hidden className="px-1 text-pub-muted">→</span>}
          </li>
        );
      })}
    </ol>
  );
}
