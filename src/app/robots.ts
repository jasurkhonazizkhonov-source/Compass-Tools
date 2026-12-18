import type { MetadataRoute } from "next";
import { resolveBaseUrl } from "@/lib/company-config";
import { PRIVATE_DISALLOW } from "@/lib/marketing/crawl-rules";

// Public marketing routes are crawlable; every authenticated CRM surface is disallowed by prefix (see crawl-rules.ts — robots.txt is
// not a security control).
//
// Staging and development hosts are never given a crawlable surface by the canonical-host rules (src/lib/canonical-host.ts).
export default function robots(): MetadataRoute.Robots {
  const base = resolveBaseUrl();
  return {
    rules: { userAgent: "*", allow: "/", disallow: PRIVATE_DISALLOW },
    sitemap: `${base}/sitemap.xml`,
  };
}
