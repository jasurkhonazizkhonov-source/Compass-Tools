"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Menu, X } from "lucide-react";
import { CompassMark } from "@/components/brand/compass-mark";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { buttonClass } from "@/components/marketing/public-ui";
import { cn } from "@/lib/utils";

export type FeatureMenuItem = { href: string; label: string; summary: string };

const PLAIN_LINKS = [
  { href: "/about", label: "About" },
  { href: "/security", label: "Security" },
  { href: "/contact", label: "Contact" },
];

const NAV_LINK =
  "relative inline-flex min-h-11 items-center font-display text-[0.8125rem] font-semibold uppercase tracking-[0.1em] transition-colors after:absolute after:inset-x-0 after:bottom-1.5 after:h-0.5 after:origin-left after:bg-pub-teal after:transition-transform after:duration-200";

function navState(active: boolean) {
  return active ? "text-white after:scale-x-100" : "text-pub-on-dark-muted after:scale-x-0 hover:text-white hover:after:scale-x-100";
}

/**
 * Public site header: ink bar, sticky, with an accessible Features menu on desktop and a disclosure menu on mobile.
 * Client component only for the open/close state and the active-page indicator; the menu data arrives as props from the server wrapper.
 */
export function SiteHeaderClient({ productName, features }: { productName: string; features: FeatureMenuItem[] }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileButtonRef = useRef<HTMLButtonElement>(null);

  // Elevation once the page has scrolled: an IntersectionObserver on a 1px sentinel at the top of the page, so there is no scroll listener.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setScrolled(!entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Features menu: closes on Escape (focus returns to its button) and on a click or tap outside it.
  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(e: PointerEvent) {
      if (!menuWrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // Mobile menu: Escape closes it and returns focus to the button.
  useEffect(() => {
    if (!mobileOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setMobileOpen(false);
      mobileButtonRef.current?.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  const featuresActive = pathname === "/features" || pathname.startsWith("/features/");

  return (
    <>
      <div ref={sentinelRef} aria-hidden className="pointer-events-none absolute left-0 top-2 h-px w-px" />
      <header
        className={cn(
          "pub-on-ink sticky top-0 z-40 border-b border-pub-on-dark-line bg-pub-ink text-pub-on-dark transition-shadow duration-200",
          scrolled && "shadow-[0_12px_30px_-18px_rgb(0_0_0/0.6)]"
        )}
      >
        <div className="mx-auto flex h-16 w-full max-w-[1180px] items-center gap-6 px-5 sm:px-8 lg:h-[72px] lg:gap-10">
          <Link href="/" className="flex shrink-0 items-center gap-3" aria-label={`${productName} home`}>
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#12233a] ring-1 ring-pub-teal/40">
              <CompassMark className="h-5 w-5" />
            </span>
            <span className="font-display text-[0.95rem] font-semibold uppercase tracking-[0.16em] text-white">{productName}</span>
          </Link>

          <nav className="hidden flex-1 items-center gap-7 lg:flex" aria-label="Main">
            <div
              ref={menuWrapRef}
              className="relative"
              onPointerEnter={(e) => e.pointerType === "mouse" && setMenuOpen(true)}
              onPointerLeave={(e) => e.pointerType === "mouse" && setMenuOpen(false)}
              onBlur={(e) => {
                if (!menuWrapRef.current?.contains(e.relatedTarget as Node | null)) setMenuOpen(false);
              }}
            >
              <div className="flex items-center">
                <Link
                  href="/features"
                  aria-current={pathname === "/features" ? "page" : undefined}
                  className={cn(NAV_LINK, navState(featuresActive))}
                  onClick={() => setMenuOpen(false)}
                >
                  Features
                </Link>
                <button
                  ref={menuButtonRef}
                  type="button"
                  aria-label="Features menu"
                  aria-expanded={menuOpen}
                  aria-controls="features-menu"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="ml-0.5 flex h-11 w-8 items-center justify-center rounded-sm text-pub-on-dark-muted transition-colors hover:text-white"
                >
                  <ChevronDown aria-hidden className={cn("h-4 w-4 transition-transform duration-200", menuOpen && "rotate-180")} />
                </button>
              </div>
              {menuOpen && (
                <div id="features-menu" className="absolute left-0 top-full z-50 w-[40rem] pt-2">
                  <ul className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-150 grid grid-cols-2 gap-1 rounded-md border border-t-[3px] border-pub-on-dark-line border-t-pub-gold bg-pub-navy p-2 shadow-pub-lift">
                    {features.map((item) => (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          onClick={() => setMenuOpen(false)}
                          aria-current={pathname === item.href ? "page" : undefined}
                          className="block rounded-sm p-3 transition-colors hover:bg-white/5 aria-[current=page]:bg-white/5"
                        >
                          <span className="block font-display text-[0.95rem] font-semibold text-white">{item.label}</span>
                          <span className="mt-0.5 block text-[13px] leading-snug text-pub-on-dark-muted">{item.summary}</span>
                        </Link>
                      </li>
                    ))}
                    <li className="col-span-2 border-t border-pub-on-dark-line pt-1">
                      <Link href="/features" onClick={() => setMenuOpen(false)} className="block rounded-sm p-3 font-display text-sm font-semibold uppercase tracking-[0.1em] text-pub-teal transition-colors hover:bg-white/5">
                        See every feature →
                      </Link>
                    </li>
                  </ul>
                </div>
              )}
            </div>
            {PLAIN_LINKS.map((link) => (
              <Link key={link.href} href={link.href} aria-current={pathname === link.href ? "page" : undefined} className={cn(NAV_LINK, navState(pathname === link.href))}>
                {link.label}
              </Link>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 lg:ml-0">
            <div className="[&_button]:text-pub-on-dark [&_button:hover]:bg-white/10 [&_button:hover]:text-white">
              <ThemeToggle />
            </div>
            <Link href="/login" className={cn(buttonClass("onDark", "hidden min-h-10 px-4 py-2 lg:inline-flex"))}>
              Client Login
            </Link>
            <Link href="/contact" className={cn(buttonClass("primary", "hidden min-h-10 px-4 py-2 sm:inline-flex"))}>
              Get in Touch
            </Link>
            <button
              ref={mobileButtonRef}
              type="button"
              className="flex h-11 w-11 items-center justify-center rounded-sm text-white lg:hidden"
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
              aria-controls="mobile-menu"
              onClick={() => setMobileOpen((v) => !v)}
            >
              {mobileOpen ? <X className="h-5 w-5" aria-hidden /> : <Menu className="h-5 w-5" aria-hidden />}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <nav
            id="mobile-menu"
            aria-label="Main mobile"
            className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-2 motion-safe:duration-200 max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-pub-on-dark-line bg-pub-ink px-5 pb-6 pt-3 lg:hidden"
          >
            <ul>
              <li>
                <Link
                  href="/features"
                  aria-current={pathname === "/features" ? "page" : undefined}
                  onClick={() => setMobileOpen(false)}
                  className={cn("flex min-h-12 items-center font-display text-base font-semibold uppercase tracking-[0.1em]", featuresActive ? "text-pub-teal" : "text-white")}
                >
                  Features
                </Link>
                <ul className="mb-2 ml-1 border-l border-pub-on-dark-line pl-4">
                  {features.map((item) => (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={pathname === item.href ? "page" : undefined}
                        onClick={() => setMobileOpen(false)}
                        className="flex min-h-11 items-center text-[15px] text-pub-on-dark-muted aria-[current=page]:text-pub-teal"
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </li>
              {PLAIN_LINKS.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    aria-current={pathname === link.href ? "page" : undefined}
                    onClick={() => setMobileOpen(false)}
                    className={cn("flex min-h-12 items-center font-display text-base font-semibold uppercase tracking-[0.1em]", pathname === link.href ? "text-pub-teal" : "text-white")}
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-col gap-3 border-t border-pub-on-dark-line pt-5">
              <Link href="/contact" onClick={() => setMobileOpen(false)} className={buttonClass("primary")}>
                Get in Touch
              </Link>
              <Link href="/login" onClick={() => setMobileOpen(false)} className={buttonClass("onDark")}>
                Client Login
              </Link>
            </div>
          </nav>
        )}
      </header>
    </>
  );
}
