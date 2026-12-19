import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { FEATURE_FLOW, MARKETING_FEATURES } from "@/lib/marketing/features-data";
import { PRODUCT_NAME } from "@/lib/company-config";

// The feature pages are the public pages Search Console reported as "discovered, not crawled". They must carry real, distinct, accurate content, be linked from
// every public page and from each other, and must never contain text that Cloudflare's e-mail obfuscation turns into a link to /cdn-cgi/l/email-protection.
const SRC = path.resolve(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf-8");

/** A public page has exactly one H1: it comes from the shared PageHero (which renders the only <h1>), the page itself must not add another. */
function expectSingleH1(page: string) {
  expect((page.match(/<PageHero[\s>]/g) ?? []).length).toBe(1);
  expect((page.match(/<h1[\s>]/g) ?? []).length).toBe(0);
  expect((read("components", "marketing", "public-ui.tsx").match(/<h1[\s>]/g) ?? []).length).toBe(1);
}
const stripComments = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");
const code = (...p: string[]) => stripComments(read(...p));

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

describe("feature content", () => {
  it("there are seven feature pages with the slugs Search Console reported", () => {
    expect(MARKETING_FEATURES.map((f) => f.slug).sort()).toEqual(["analytics", "bookings", "customer-management", "email", "leads", "quotes", "sequences"]);
  });

  it.each(MARKETING_FEATURES.map((f) => [f.slug, f] as const))("%s has a unique title, three steps, controls and valid related pages", (_slug, f) => {
    const full = `${f.seoTitle} — ${PRODUCT_NAME}`;
    expect(full.length, full).toBeLessThanOrEqual(70);
    expect(f.seoTitle.length).toBeGreaterThan(15);
    expect(f.steps).toHaveLength(3);
    for (const step of f.steps) {
      expect(step.title.length).toBeGreaterThan(5);
      expect(step.body.length).toBeGreaterThan(60);
    }
    expect(f.inControl.length).toBeGreaterThanOrEqual(1);
    expect(f.bullets).toHaveLength(4);
    expect(f.related).toHaveLength(3);
    expect(new Set(f.related).size).toBe(3);
    expect(f.related).not.toContain(f.slug);
    for (const slug of f.related) expect(MARKETING_FEATURES.map((x) => x.slug)).toContain(slug);
  });

  it("no two pages share a title, headline, description or step text", () => {
    const unique = (values: string[]) => expect(new Set(values).size).toBe(values.length);
    unique(MARKETING_FEATURES.map((f) => f.seoTitle));
    unique(MARKETING_FEATURES.map((f) => f.headline));
    unique(MARKETING_FEATURES.map((f) => f.description));
    unique(MARKETING_FEATURES.flatMap((f) => f.steps.map((s) => s.body)));
  });

  it("every feature page is linked from at least one other feature page, not only from menus", () => {
    for (const f of MARKETING_FEATURES) {
      expect(MARKETING_FEATURES.some((o) => o.slug !== f.slug && o.related.includes(f.slug)), f.slug).toBe(true);
    }
  });

  it("makes no claim the product cannot substantiate: no customer counts, ratings, prices, awards, guarantees or certifications", () => {
    const text = code("lib", "marketing", "features-data.ts");
    expect(text).not.toMatch(/\b(guarantee[sd]?|award|certified|certification|testimonial|trusted by|rated|free trial|per month|money-back)\b/i);
    expect(text).not.toMatch(/\b\d[\d,]*\+?\s+(customers|agencies|users|bookings|travel agents)\b/i);
    expect(text).not.toMatch(/\$\s?\d/);
    expect(text).not.toMatch(/business\s*flights|\bBFT\b/i);
  });

  it("says plainly that the CRM records payments and does not charge customers", () => {
    const bookings = MARKETING_FEATURES.find((f) => f.slug === "bookings")!;
    expect(bookings.inControl.join(" ")).toMatch(/not a payment processor and does not itself charge customers/);
  });
});

describe("meta descriptions and the overview's workflow", () => {
  it("every feature page has its own meta description of 110 to 160 characters, different from its card summary and from every other page's", () => {
    for (const f of MARKETING_FEATURES) {
      expect(f.metaDescription.length, f.slug).toBeGreaterThanOrEqual(110);
      expect(f.metaDescription.length, f.slug).toBeLessThanOrEqual(160);
      expect(f.metaDescription, f.slug).not.toBe(f.summary);
    }
    const all = MARKETING_FEATURES.map((f) => f.metaDescription);
    expect(new Set(all).size).toBe(all.length);
  });

  it("the detail page puts that description in its metadata", () => {
    expect(code("app", "(marketing)", "features", "[slug]", "page.tsx")).toMatch(/description: feature\.metaDescription/);
  });

  it("the workflow on the overview has five steps, each pointing at an existing feature page, in an order that follows a customer", () => {
    expect(FEATURE_FLOW).toHaveLength(5);
    expect(new Set(FEATURE_FLOW.map((x) => x.slug)).size).toBe(5);
    for (const item of FEATURE_FLOW) {
      expect(MARKETING_FEATURES.map((f) => f.slug), item.slug).toContain(item.slug);
      expect(item.body.length, item.slug).toBeGreaterThan(60);
    }
    expect(FEATURE_FLOW.map((x) => x.slug)).toEqual(["leads", "quotes", "bookings", "sequences", "analytics"]);
  });

  it("the workflow text makes no claim the product cannot substantiate", () => {
    const text = FEATURE_FLOW.map((x) => x.body).join(" ") + " " + MARKETING_FEATURES.map((f) => f.metaDescription).join(" ");
    expect(text).not.toMatch(/\b(guarantee[sd]?|award|certified|certification|testimonial|trusted by|rated|free trial|per month|money-back|best|leading|#1)\b/i);
    expect(text).not.toMatch(/\b\d[\d,]*\+?\s+(customers|agencies|users|bookings|travel agents)\b/i);
    expect(text).not.toMatch(/business\s*flights|\bBFT\b/i);
  });

  it("the overview page renders the workflow with a link to every step and keeps a single H1", () => {
    const page = code("app", "(marketing)", "features", "page.tsx");
    expect(page).toContain("From first inquiry to a confirmed booking");
    // The stages are drawn by the shared FlowPath component (workflow.tsx): every stage is a link to its page.
    expect(page).toMatch(/<FlowPath\s*\/>/);
    const flow = read("components", "marketing", "workflow.tsx");
    expect(flow).toMatch(/FEATURE_FLOW\.map\(/);
    expect(flow).toMatch(/href=\{`\/features\/\$\{item\.slug\}`\}/);
    expectSingleH1(page);
  });
});

describe("linking", () => {
  it("the footer, on every public page, links to every feature page", () => {
    const footer = read("components", "marketing", "site-footer.tsx");
    expect(footer).toMatch(/\.\.\.MARKETING_FEATURES\.map\(/);
    expect(footer).not.toMatch(/MARKETING_FEATURES\.slice\(/);
  });

  it("the detail page has one H1, a How it works list, a controls list, related-feature links and links to Security, Privacy, About and Contact", () => {
    const page = read("app", "(marketing)", "features", "[slug]", "page.tsx");
    expectSingleH1(page);
    for (const heading of ["How it works", "What stays in your hands", "Related features"]) expect(page).toContain(heading);
    for (const href of ["/security", "/privacy", "/about", "/contact", "/features"]) expect(page).toContain(`href="${href}"`);
    expect(page).toMatch(/feature\.related/);
    expect(page).toMatch(/feature\.seoTitle/);
  });
});

describe("e-mail obfuscation", () => {
  // Cloudflare "Email Address Obfuscation" rewrites any e-mail-shaped text in a page into <a href="/cdn-cgi/l/email-protection">. Crawlers follow that link and it
  // answers 404. Public markup therefore must not contain e-mail-shaped text at all (the sample "sent mail" panel shows names, not addresses).
  const EMAIL_SHAPED = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/;
  const dirs = [path.join(SRC, "app", "(marketing)"), path.join(SRC, "components", "marketing"), path.join(SRC, "lib", "marketing")];
  const files = dirs.flatMap(filesUnder).filter((f) => /\.(tsx?|mdx?)$/.test(f) && !f.includes("__tests__"));

  it("no public marketing source file contains e-mail-shaped text", () => {
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      // A placeholder="…" attribute is not page text: Cloudflare leaves attributes alone (the live /contact page, whose form has one, carries no /cdn-cgi/ link).
      const visible = stripComments(readFileSync(file, "utf-8")).replace(/placeholder=(?:"[^"]*"|\{[^}]*\})/g, "");
      expect(visible, path.relative(SRC, file)).not.toMatch(EMAIL_SHAPED);
    }
  });

  it("the sample sent-mail panel lists names", () => {
    expect(read("components", "marketing", "mock-crm-panel.tsx")).toContain('to: "J. Alvarez"');
  });
});
