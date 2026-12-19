import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

// Guards for the public website design system (docs/PUBLIC_SITE_DESIGN_SYSTEM.md): the new look must stay confined to the public pages, every page
// must be built from the shared hero (one H1), and the motion rules must hold. Source-level checks, like the other page tests in this folder.
const SRC = path.resolve(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf-8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

describe("the design stays inside the public pages", () => {
  it("public-site.css is imported by the marketing layout and by nothing else", () => {
    const importers = walk(SRC)
      .filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes("__tests__"))
      .filter((f) => /^\s*(@)?import\b[^;\n]*public-site\.css/m.test(readFileSync(f, "utf-8")))
      .map((f) => path.relative(SRC, f).replace(/\\/g, "/"));
    expect(importers).toEqual(["app/(marketing)/layout.tsx"]);
  });

  it("every selector in public-site.css is scoped to the .pub wrapper (or is a keyframe / media rule)", () => {
    const css = stripComments(read("app", "(marketing)", "public-site.css"));
    const selectors = [...css.matchAll(/(^|\})\s*([^{}@]+?)\s*\{/g)].map((m) => m[2].trim()).filter((s) => !/^(from|to|\d+%)/.test(s));
    expect(selectors.length).toBeGreaterThan(5);
    for (const selector of selectors) {
      for (const part of selector.split(",").map((s) => s.trim())) expect(part, `unscoped selector: ${part}`).toMatch(/^(\.pub|\.dark \.pub)(\b|[\s:.[])/);
    }
  });

  it("the display font is loaded by the marketing layout only, never the root layout", () => {
    expect(read("app", "(marketing)", "layout.tsx")).toMatch(/Barlow\(/);
    expect(read("app", "layout.tsx")).not.toMatch(/Barlow/);
  });

  it("the new colour tokens are additions only: every token the CRM relies on is still defined", () => {
    const globals = read("app", "globals.css");
    for (const token of ["--color-background", "--color-primary", "--color-border", "--color-sidebar", "--font-heading"]) expect(globals).toContain(token);
    const block = globals.match(/\/\* Public website[\s\S]*?\n@theme inline \{([\s\S]*?)\n\}/);
    expect(block).not.toBeNull();
    for (const name of [...block![1].matchAll(/--([a-z0-9-]+):/g)].map((m) => m[1])) expect(name).toMatch(/^(color-pub-|font-display|shadow-pub-)/);
  });

  it("no CRM, login or customer page uses the public components or tokens", () => {
    const offenders = walk(path.join(SRC, "app"))
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__") && !f.includes(`${path.sep}(marketing)${path.sep}`))
      .filter((f) => /components\/marketing\/(public-ui|workflow|legal-layout|site-header|site-footer)|\bpub-(ink|navy|teal|gold|accent)\b/.test(readFileSync(f, "utf-8")))
      .map((f) => path.relative(SRC, f).replace(/\\/g, "/"));
    expect(offenders).toEqual([]);
  });
});

describe("page structure", () => {
  const pages = ["page.tsx", "features/page.tsx", "features/[slug]/page.tsx", "about/page.tsx", "security/page.tsx", "contact/page.tsx", "privacy/page.tsx", "terms/page.tsx"];

  it("every public page is built from the shared hero (directly, or through LegalDocument) and writes no <h1> of its own", () => {
    for (const page of pages) {
      const source = read("app", "(marketing)", ...page.split("/"));
      expect(/<PageHero[\s>]/.test(source) || /<LegalDocument[\s>]/.test(source), `${page} has no shared hero`).toBe(true);
      expect(source, `${page} writes its own h1`).not.toMatch(/<h1[\s>]/);
    }
    expect(read("components", "marketing", "legal-layout.tsx")).toMatch(/<PageHero[\s>]/);
  });

  it("the legal pages keep every section inside LegalSection so the table of contents lists it", () => {
    for (const page of ["privacy", "terms"]) {
      const source = read("app", "(marketing)", page, "page.tsx");
      expect(source).not.toMatch(/<h2[\s>]/);
      expect((source.match(/<LegalSection /g) ?? []).length).toBeGreaterThanOrEqual(10);
    }
  });
});

describe("motion", () => {
  it("honours prefers-reduced-motion in the stylesheet and in Reveal", () => {
    expect(read("app", "(marketing)", "public-site.css")).toMatch(/prefers-reduced-motion:\s*reduce/);
    expect(read("components", "marketing", "reveal.tsx")).toMatch(/prefers-reduced-motion:\s*reduce/);
  });

  it("animates only opacity and transform (no layout properties) and uses no scroll listener or animation library", () => {
    const css = stripComments(read("app", "(marketing)", "public-site.css"));
    for (const keyframes of css.match(/@keyframes[\s\S]*?\n\}/g) ?? []) expect(keyframes).not.toMatch(/\b(top|left|right|bottom|width|height|margin|padding)\s*:/);
    for (const file of ["site-header-client.tsx", "reveal.tsx"]) {
      const source = stripComments(read("components", "marketing", file));
      expect(source).not.toMatch(/addEventListener\(\s*["']scroll["']/);
      expect(source).not.toMatch(/framer-motion|gsap|react-spring/);
    }
  });

  it("adds no animation library to the dependencies", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(SRC, "..", "package.json"), "utf-8"));
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(names.filter((n) => /framer-motion|^motion$|gsap|react-spring|lottie|aos$/.test(n))).toEqual([]);
  });
});

describe("accessibility of the shared chrome", () => {
  it("the header menus are disclosures with aria-expanded / aria-controls and close on Escape", () => {
    const header = read("components", "marketing", "site-header-client.tsx");
    expect(header).toMatch(/aria-expanded=\{menuOpen\}/);
    expect(header).toMatch(/aria-expanded=\{mobileOpen\}/);
    expect(header).toMatch(/aria-controls="features-menu"/);
    expect(header).toMatch(/aria-controls="mobile-menu"/);
    expect((header.match(/e\.key !== "Escape"/g) ?? []).length).toBe(2);
  });

  it("the trailing breadcrumb is marked as the current page", () => {
    expect(read("components", "marketing", "public-ui.tsx")).toMatch(/aria-current=\{last \? "page" : undefined\}/);
  });
});
