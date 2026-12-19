"use client";

import { useEffect, useRef } from "react";

/**
 * Scroll-triggered entrance for below-the-fold public marketing sections.
 * Progressive enhancement, not a dependency: the wrapped content renders
 * fully visible by default (plain div, no inline style, no class that
 * hides it) — a visitor with JavaScript disabled, slow, or blocked sees
 * the real content immediately, same as without this component at all.
 *
 * How it decides, without reading layout: one IntersectionObserver per
 * block. Its FIRST callback says whether the block is already on screen.
 * If it is, the block is left exactly as rendered (no hide-then-show flash).
 * If it is not, the block is hidden (opacity/transform, instantly, while it
 * is off screen anyway) and revealed with a transition the first time it
 * scrolls into view. No getBoundingClientRect, no scroll listener, so many
 * blocks on one page cannot cause repeated forced layouts during hydration.
 * Skipped entirely when the visitor prefers reduced motion. Only opacity and
 * transform change, so it never moves surrounding content (no layout shift).
 */
export function Reveal({
  children,
  className,
  delayMs = 0,
}: {
  children: React.ReactNode;
  className?: string;
  delayMs?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof IntersectionObserver === "undefined") return;

    let armed = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!armed) {
          armed = true;
          if (entry.isIntersecting) {
            // Already on screen when the page loaded: leave it alone.
            observer.disconnect();
            return;
          }
          el.style.opacity = "0";
          el.style.transform = "translateY(16px)";
          // The transition is attached on the next frame so that the hide above is instant, not animated.
          requestAnimationFrame(() => {
            el.style.transition = `opacity 600ms cubic-bezier(0.2, 0.7, 0.2, 1) ${delayMs}ms, transform 600ms cubic-bezier(0.2, 0.7, 0.2, 1) ${delayMs}ms`;
          });
          return;
        }
        if (!entry.isIntersecting) return;
        el.style.opacity = "1";
        el.style.transform = "translateY(0)";
        observer.disconnect();
      },
      { threshold: 0.12, rootMargin: "0px 0px -8% 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [delayMs]);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
