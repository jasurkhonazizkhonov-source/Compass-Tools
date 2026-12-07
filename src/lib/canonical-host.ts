// One preferred address for the public site. The origin the pages announce as canonical (APP_BASE_URL, baked in at build time) is the only one that
// should answer: the same page under the other `www` spelling of the host is sent to it with a permanent redirect, so a crawler is not offered two
// copies of every page and told by a tag which one counts.
//
// Deliberately narrow:
//  * only the public marketing pages, robots.txt and sitemap.xml. Never /login, the CRM, /api, /quote/ or server actions: a session cookie belongs to one host, so a
//    staff sign-in must never be moved to another host by a rule written for crawlers;
//  * only when APP_BASE_URL is a real https host name (not localhost, an IP address or a preview URL), so a development or preview build redirects nothing;
//  * the target is the configured origin itself, which never matches its own rule, so no loop is possible.
//
// http -> https is a different rule (https-redirect.ts, driven by Cloudflare's CF-Visitor header). This rule is listed FIRST, so `http://www.example.com/x` reaches
// `https://example.com/x` in a single hop instead of two.

/** The public pages the rule covers. Next.js route patterns; `:slug` is passed through to the destination. */
export const CANONICAL_HOST_PATHS = ["/", "/features", "/features/:slug", "/about", "/contact", "/security", "/privacy", "/terms", "/robots.txt", "/sitemap.xml"];

export type CanonicalHostRedirect = {
  source: string;
  has: { type: "host"; value: string }[];
  destination: string;
  permanent: true;
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The other spelling of a host: with or without a leading `www.`. null when the origin is not a public https host name. */
export function alternateHost(origin: string | undefined): { canonicalOrigin: string; alternate: string } | null {
  if (!origin) return null;
  let url: URL;
  try {
    url = new URL(origin.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") return null;
  if (url.port || url.username || url.password) return null;
  if (!host.includes(".") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return null; // localhost, IPv4, IPv6
  if (/(^|\.)(vercel\.app|workers\.dev|localhost|local|test|example)$/.test(host)) return null; // preview / development hosts
  const alternate = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  if (!alternate.includes(".")) return null; // "www.com" must never be produced
  return { canonicalOrigin: `https://${host}`, alternate };
}

/** The redirect rules for next.config.ts `redirects()`. Empty when there is nothing safe to redirect. */
export function canonicalHostRedirects(origin: string | undefined): CanonicalHostRedirect[] {
  const target = alternateHost(origin);
  if (!target) return [];
  return CANONICAL_HOST_PATHS.map((source) => ({
    source,
    has: [{ type: "host" as const, value: `^${escapeRegex(target.alternate)}$` }],
    destination: source === "/" ? `${target.canonicalOrigin}/` : `${target.canonicalOrigin}${source}`,
    permanent: true as const,
  }));
}
