import Link from "next/link";
import { CompassMark } from "@/components/brand/compass-mark";
import { PRODUCT_NAME } from "@/lib/company-config";
import { MARKETING_FEATURES } from "@/lib/marketing/features-data";
import { Container } from "@/components/marketing/public-ui";

const FOOTER_COLUMNS = [
  {
    heading: "Product",
    links: [
      { href: "/features", label: "All features" },
      ...MARKETING_FEATURES.map((f) => ({ href: `/features/${f.slug}`, label: f.navLabel })),
    ],
  },
  {
    heading: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/security", label: "Security" },
      { href: "/contact", label: "Get in Touch" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/terms", label: "Terms of Service" },
    ],
  },
  {
    heading: "Access",
    links: [{ href: "/login", label: "Client Login" }],
  },
];

const LINK = "inline-flex min-h-9 items-center text-sm text-pub-on-dark-muted transition-colors hover:text-white";

export function SiteFooter() {
  return (
    <footer className="pub-on-ink border-t border-pub-on-dark-line bg-[#050c17] text-pub-on-dark-muted">
      <Container className="py-14">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_repeat(4,1fr)]">
          <div className="sm:col-span-2 lg:col-span-1">
            <Link href="/" className="inline-flex items-center gap-3" aria-label={`${PRODUCT_NAME} home`}>
              <span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#12233a] ring-1 ring-pub-teal/40">
                <CompassMark className="h-5 w-5" />
              </span>
              <span className="font-display text-[0.95rem] font-semibold uppercase tracking-[0.16em] text-white">{PRODUCT_NAME}</span>
            </Link>
            <p className="mt-4 max-w-[260px] text-sm leading-relaxed">A CRM built for travel agencies to manage leads, quotes, and bookings in one place.</p>
          </div>
          {FOOTER_COLUMNS.map((col) => (
            <nav key={col.heading} aria-label={col.heading}>
              <h2 className="font-display text-xs font-semibold uppercase tracking-[0.18em] text-white">{col.heading}</h2>
              <ul className="mt-3">
                {col.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} className={LINK}>
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="mt-12 flex flex-col gap-2 border-t border-pub-on-dark-line pt-6 text-xs sm:flex-row sm:items-center sm:justify-between">
          <p>
            &copy; {new Date().getFullYear()} {PRODUCT_NAME}. All rights reserved.
          </p>
        </div>
      </Container>
    </footer>
  );
}
