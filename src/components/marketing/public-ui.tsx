import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { MarketingFeature } from "@/lib/marketing/features-data";

/*
 * Public website building blocks (Concept C "Enterprise Confidence").
 * Server components only: no client JavaScript is needed for any of these, which keeps the public pages fast.
 * Documentation: docs/PUBLIC_SITE_DESIGN_SYSTEM.md
 */

export function Container({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("mx-auto w-full max-w-[1180px] px-5 sm:px-8", className)}>{children}</div>;
}

// ── Buttons ────────────────────────────────────────────────────────────────
const BUTTON_BASE =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-sm border px-6 py-2.5 font-display text-[0.8125rem] font-semibold uppercase tracking-[0.1em] transition-[background-color,border-color,color,transform] duration-200 active:translate-y-px";
const BUTTON_VARIANTS = {
  /** Brand action: teal with ink text (7.5:1). Use for the single main action in a section. */
  primary: "border-pub-teal bg-pub-teal text-pub-ink hover:border-white hover:bg-white",
  /** Secondary action on an ink / navy band. */
  onDark: "border-[#3a4d6c] text-pub-on-dark hover:border-pub-teal hover:text-white",
  /** Secondary action on a light surface. */
  onLight: "border-pub-line text-pub-text hover:border-pub-accent hover:text-pub-accent",
  /** Primary action on a light surface (teal fill would be too light for text-free contrast, so ink fill). */
  ink: "border-pub-ink bg-pub-ink text-white hover:border-pub-teal hover:bg-pub-navy-2",
} as const;
export type ButtonVariant = keyof typeof BUTTON_VARIANTS;

export function buttonClass(variant: ButtonVariant = "primary", className?: string) {
  return cn(BUTTON_BASE, BUTTON_VARIANTS[variant], className);
}

export function ButtonLink({
  href,
  variant = "primary",
  arrow = false,
  className,
  children,
}: {
  href: string;
  variant?: ButtonVariant;
  arrow?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link href={href} className={cn(buttonClass(variant, className), "group/btn")}>
      {children}
      {arrow && <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover/btn:translate-x-0.5" aria-hidden />}
    </Link>
  );
}

// ── Typography ─────────────────────────────────────────────────────────────
/** Small uppercase label with the gold hairline: the signature of the system. */
export function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-center gap-3 font-display text-xs font-semibold uppercase tracking-[0.2em] text-pub-accent", className)}>
      <span aria-hidden className="h-px w-7 shrink-0 bg-pub-gold" />
      {children}
    </p>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  lede,
  as: Tag = "h2",
  id,
  className,
}: {
  eyebrow?: string;
  title: React.ReactNode;
  lede?: React.ReactNode;
  as?: "h1" | "h2";
  id?: string;
  className?: string;
}) {
  return (
    <div className={cn("max-w-2xl", className)}>
      {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
      <Tag id={id} className={cn("font-display text-[clamp(1.75rem,3.6vw,2.5rem)] font-semibold leading-[1.1] tracking-tight text-pub-text text-balance", eyebrow && "mt-3")}>
        {title}
      </Tag>
      {lede && <p className="mt-4 text-pretty text-lg leading-relaxed text-pub-muted">{lede}</p>}
    </div>
  );
}

// ── Sections ───────────────────────────────────────────────────────────────
const SECTION_TONES = {
  light: "bg-pub-bg",
  paper: "bg-pub-paper",
  navy: "pub-on-ink bg-pub-navy text-pub-on-dark",
  ink: "pub-on-ink bg-pub-ink text-pub-on-dark",
} as const;

export function Section({
  tone = "light",
  id,
  labelledBy,
  className,
  children,
}: {
  tone?: keyof typeof SECTION_TONES;
  id?: string;
  labelledBy?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={cn("py-16 sm:py-24", SECTION_TONES[tone], className)}>
      {children}
    </section>
  );
}

// ── Page hero + breadcrumbs ────────────────────────────────────────────────
export type Crumb = { label: string; href?: string };

export function Breadcrumbs({ trail }: { trail: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-6">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 font-display text-xs font-semibold uppercase tracking-[0.14em] text-pub-on-dark-muted">
        {trail.map((crumb, i) => {
          const last = i === trail.length - 1;
          return (
            <li key={crumb.label} className="flex items-center gap-2">
              {crumb.href && !last ? (
                <Link href={crumb.href} className="transition-colors hover:text-white">
                  {crumb.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className={last ? "text-pub-teal" : undefined}>
                  {crumb.label}
                </span>
              )}
              {!last && <span aria-hidden>/</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The dark band that opens every public page. `aside` is an optional product panel shown beside the headline on wide screens. */
export function PageHero({
  trail,
  eyebrow,
  title,
  lede,
  actions,
  aside,
  size = "page",
}: {
  trail?: Crumb[];
  eyebrow?: string;
  title: React.ReactNode;
  lede?: React.ReactNode;
  actions?: React.ReactNode;
  aside?: React.ReactNode;
  size?: "page" | "home";
}) {
  const home = size === "home";
  return (
    <section className={cn("pub-on-ink pub-hero-glow relative overflow-hidden bg-pub-ink text-pub-on-dark", home ? "pb-28 pt-14 sm:pt-20 lg:pb-36" : "pb-14 pt-10 sm:pb-20 sm:pt-14")}>
      <Container className={cn("relative", aside && "grid items-center gap-12 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16")}>
        <div>
          {trail && <Breadcrumbs trail={trail} />}
          {eyebrow && <Eyebrow className="pub-rise">{eyebrow}</Eyebrow>}
          <h1
            className={cn(
              "pub-rise font-display font-semibold tracking-tight text-white text-balance [overflow-wrap:anywhere]",
              eyebrow && "mt-4",
              home ? "text-[clamp(2.25rem,6vw,4rem)] leading-[1.02]" : "text-[clamp(2rem,4.6vw,3.25rem)] leading-[1.06]"
            )}
            style={{ "--pub-delay": "60ms" } as React.CSSProperties}
          >
            {title}
          </h1>
          {lede && (
            <p
              className={cn("pub-rise mt-5 max-w-xl text-pretty leading-relaxed text-pub-on-dark-muted", home ? "text-lg sm:text-xl" : "text-base sm:text-lg")}
              style={{ "--pub-delay": "140ms" } as React.CSSProperties}
            >
              {lede}
            </p>
          )}
          {actions && (
            <div className="pub-rise mt-8 flex flex-col gap-3 sm:flex-row" style={{ "--pub-delay": "220ms" } as React.CSSProperties}>
              {actions}
            </div>
          )}
        </div>
        {aside && (
          <div className="pub-rise" style={{ "--pub-delay": "280ms" } as React.CSSProperties}>
            {aside}
          </div>
        )}
      </Container>
    </section>
  );
}

// ── Cards ──────────────────────────────────────────────────────────────────
export function FeatureCard({ feature, index, as: Heading = "h3" }: { feature: MarketingFeature; index: number; as?: "h2" | "h3" }) {
  const Icon = feature.icon;
  return (
    <Link
      href={`/features/${feature.slug}`}
      className="pub-card group flex h-full flex-col rounded-md border border-t-[3px] border-pub-line border-t-pub-teal bg-pub-surface p-6 hover:border-pub-line hover:border-t-pub-gold"
    >
      <span className="flex items-center justify-between">
        <span className="font-display text-xs font-semibold tracking-[0.2em] text-pub-muted">{String(index + 1).padStart(2, "0")}</span>
        <Icon className="h-5 w-5 text-pub-accent" aria-hidden />
      </span>
      <Heading className="mt-4 font-display text-xl font-semibold leading-snug tracking-tight text-pub-text">{feature.navLabel}</Heading>
      <p className="mt-2 flex-1 text-[15px] leading-relaxed text-pub-muted">{feature.summary}</p>
      <span className="mt-5 inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-semibold uppercase tracking-[0.1em] text-pub-accent">
        Learn more <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
      </span>
    </Link>
  );
}

/** Four statements, each taken from the Security page. Overlaps the bottom of the hero. */
const TRUST_ITEMS = [
  { title: "Verified sign-in", body: "Every credential is verified server-side before a session is created." },
  { title: "Encrypted credentials", body: "Email-sending tokens are stored encrypted, never in plain text." },
  { title: "Role-based access", body: "Roles are enforced on the server, on every request." },
  { title: "Encrypted card data", body: "Card numbers are encrypted before storage, and every reveal is logged." },
];

export function TrustBar() {
  return (
    <section aria-label="Security at a glance" className="relative z-10 -mt-16 lg:-mt-20">
      <Container>
        <ul className="grid gap-px overflow-hidden rounded-md border border-t-[3px] border-pub-line border-t-pub-gold bg-pub-line shadow-pub-lift sm:grid-cols-2 lg:grid-cols-4">
          {TRUST_ITEMS.map((item) => (
            <li key={item.title} className="bg-pub-surface p-5 sm:p-6">
              <p className="flex items-center gap-2.5 font-display text-base font-semibold text-pub-text">
                <span aria-hidden className="h-2 w-2 shrink-0 rotate-45 bg-pub-teal" />
                {item.title}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-pub-muted">{item.body}</p>
            </li>
          ))}
        </ul>
      </Container>
    </section>
  );
}

/** Closing call to action: ink band with a gold top rule. */
export function CtaBand({
  title,
  body,
  primary = { href: "/contact", label: "Get in Touch" },
  secondary,
  headingId,
}: {
  title: string;
  body?: string;
  primary?: { href: string; label: string };
  secondary?: { href: string; label: string };
  headingId?: string;
}) {
  return (
    <section aria-labelledby={headingId} className="pub-on-ink border-t border-pub-gold bg-pub-ink py-16 text-center text-pub-on-dark sm:py-24">
      <Container>
        <h2 id={headingId} className="mx-auto max-w-2xl font-display text-[clamp(1.75rem,4vw,2.75rem)] font-semibold leading-[1.1] tracking-tight text-white text-balance">
          {title}
        </h2>
        {body && <p className="mx-auto mt-4 max-w-xl text-pretty text-lg leading-relaxed text-pub-on-dark-muted">{body}</p>}
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <ButtonLink href={primary.href} variant="primary" arrow>
            {primary.label}
          </ButtonLink>
          {secondary && (
            <ButtonLink href={secondary.href} variant="onDark">
              {secondary.label}
            </ButtonLink>
          )}
        </div>
      </Container>
    </section>
  );
}

/** Dark call-out panel (gold top rule) used inside light sections, e.g. "What stays in your hands". */
export function InkPanel({ title, children, className, id }: { title: string; children: React.ReactNode; className?: string; id?: string }) {
  return (
    <aside aria-labelledby={id} className={cn("pub-on-ink rounded-md border border-t-[3px] border-pub-on-dark-line border-t-pub-gold bg-pub-ink p-6 text-pub-on-dark sm:p-7", className)}>
      <h2 id={id} className="font-display text-xl font-semibold text-white">
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </aside>
  );
}
