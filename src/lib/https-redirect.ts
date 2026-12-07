// Backstop for "Always Use HTTPS": a request that reached Cloudflare over plain HTTP is answered with a permanent redirect to the same host and path over
// HTTPS. The setting that should do this lives in the Cloudflare dashboard (docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md); this keeps the application from serving
// its sign-in page over HTTP when that setting is off or is switched off later.
//
// The only evidence used is Cloudflare's own `CF-Visitor` header ({"scheme":"http"}), which Cloudflare writes itself on every request it forwards and which
// describes the VISITOR's connection (not the encrypted tunnel to the origin), so an HTTPS visitor can never be redirected and no loop is possible. Requests
// that do not come through Cloudflare (the container health check, the website's calls on the private network) carry no such header and are left alone.
// A caller that sends the header directly only redirects itself. Checked on a running server: pages, API routes and the files in public/ are redirected; the
// hashed build files under /_next/static/ are not (Next.js serves them before redirects), which only the Cloudflare setting covers.

/** Matches the whole header value, so a scheme of "https" is never taken for "http". */
export const CF_VISITOR_HTTP = '.*"scheme":"http".*';

export const HTTPS_UPGRADE_REDIRECT = {
  source: "/:path*",
  has: [
    { type: "header" as const, key: "cf-visitor", value: CF_VISITOR_HTTP },
    { type: "host" as const, value: "(?<host>.*)" },
  ],
  destination: "https://:host/:path*",
  permanent: true,
};
