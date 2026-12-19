import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// docs/PUBLIC_QUOTE_URL.md tells the website's owner which request paths to forward to the CRM. Those patterns are read FROM THE DOCUMENT here, so the document and this test cannot drift
// apart, and they are tried against hostile paths: forwarding a loose "/crm-static/*" would let a dot-segment such as /crm-static/%2e%2e/api/health reach any public CRM route
// (a web server normalises it before routing — measured on a production build), so each pattern must be safe on its own.

const doc = fs.readFileSync(path.resolve(__dirname, "../../../docs/PUBLIC_QUOTE_URL.md"), "utf8");
const patterns = [...doc.matchAll(/`(\^\/[^`]+\$)`/g)].map((m) => m[1]);
const compile = (prefix: string) => {
  const src = patterns.find((p) => p.startsWith(prefix));
  if (!src) throw new Error(`pattern starting ${prefix} is missing from docs/PUBLIC_QUOTE_URL.md`);
  return new RegExp(src);
};
const TOKEN = "A".repeat(32);

describe("the documented forwarding allow-list", () => {
  it("lists exactly the three shapes the quote pages need", () => {
    expect(patterns.filter((p) => /^\^\/(quote|api\/track|crm-static)\//.test(p))).toHaveLength(3);
  });

  it("accepts the quote page, its two sub-pages and the open-tracking pixel for a real-length token, and nothing else under those paths", () => {
    const quote = compile("^/quote/");
    for (const ok of [`/quote/${TOKEN}`, `/quote/${TOKEN}/book`, `/quote/${TOKEN}/confirmation`]) expect(quote.test(ok)).toBe(true);
    for (const bad of [`/quote/${TOKEN}/`, `/quote/${TOKEN}/admin`, `/quote/${TOKEN.slice(1)}`, `/quote/${TOKEN}A`, `/quote/${TOKEN}/../x`, `/quote/%2e%2e/api/health`, "/quote/", "/quote", `/quote/${TOKEN}/book/extra`]) expect(quote.test(bad)).toBe(false);
    const pixel = compile("^/api/track/");
    expect(pixel.test(`/api/track/quote-open/${TOKEN}`)).toBe(true);
    for (const bad of ["/api/track/quote-open/", `/api/track/${TOKEN}`, `/api/track/quote-open/${TOKEN}/x`, "/api/health", `/api/track/quote-open/../../health`]) expect(pixel.test(bad)).toBe(false);
  });

  it("accepts built static files and rejects every dot-segment, encoded or empty-segment trick on its own", () => {
    const assets = compile("^/crm-static/");
    for (const ok of ["/crm-static/_next/static/chunks/0abc-def_123.js", "/crm-static/_next/static/css/app.5f3a.css", "/crm-static/_next/static/media/font.woff2", "/crm-static/_next/static/BUILD_ID-1/_buildManifest.js"]) expect(assets.test(ok)).toBe(true);
    for (const bad of [
      "/crm-static/_next/static/../../api/health",
      "/crm-static/_next/static/chunks/../../../api/health",
      "/crm-static/_next/static/%2e%2e/api/health",
      "/crm-static/%2e%2e/api/health",
      "/crm-static/_next/static/%2E%2E%2Fapi/health",
      "/crm-static/_next/static/a/./b.js",
      "/crm-static/_next/static//x.js",
      "/crm-static/_next/static/a..b.js",
      "/crm-static/_next/static/.hidden",
      "/crm-static/_next/static/a.js/",
      "/crm-static/_next/static/a%00.js",
      "/crm-static/_next/static/a\\..\\b.js",
      "/crm-static/api/health",
      "/crm-static/quote/x",
      "/crm-static/_next/data/x.json",
      "/crm-static/uploads/companies/x/y.pdf",
      "/crm-static/_next/static/",
      "/crm-static/",
      "/api/health",
    ])
      expect(assets.test(bad), bad).toBe(false);
  });

  // When a production build is present locally, every file it produced must be forwardable (so the strict pattern cannot break the quote page's scripts and styles).
  const staticDir = path.resolve(__dirname, "../../../.next/static");
  const maybe = fs.existsSync(staticDir) ? it : it.skip;
  maybe("matches every file of the local production build's static folder", () => {
    const assets = compile("^/crm-static/");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.push(`/crm-static/_next/static/${path.relative(staticDir, full).split(path.sep).join("/")}`);
      }
    };
    walk(staticDir);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => !assets.test(f))).toEqual([]);
  });
});
