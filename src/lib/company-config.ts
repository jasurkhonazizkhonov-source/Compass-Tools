// URL utilities shared by every branding-aware module, plus the shared
// resolved-branding shape. Company branding itself (name/logo/website/
// signature) is no longer a hardcoded constant here — see
// src/server/queries/company.ts, which resolves it per-Company from the
// database (Compass Tools serves many travel agencies; each has its own).
//
// PRODUCT_NAME is the one deliberate exception: it names Compass Tools
// itself (the CRM platform), never a customer's own company, and is never
// configurable — used only for internal-CRM chrome and pre-authentication
// pages (e.g. the login screen), which by definition can't yet know which
// company a visitor belongs to.
export const PRODUCT_NAME = "Compass Tools";

/** Resolved, ready-to-render company branding — every field has a sensible
 * default except logoEmailUrl, so callers never need to null-check before
 * rendering name/website/phone/brandColor/signature. See
 * src/server/queries/company.ts. */
export type ResolvedCompanyBranding = {
  id: string;
  name: string;
  website: string | null;
  phone: string | null;
  brandColor: string;
  /** Absolute URL or data: URI, already resolved via absoluteUrl() — ready
   * to drop straight into an <img src>. logoWebUrl/logoIconUrl only ever
   * render inside an authenticated, same-origin CRM tab, so they always
   * have a value even in the worst case (the app's own static /logo.png
   * route, reachable from that tab regardless of the file's presence on
   * disk at request time). logoEmailUrl is different: it's embedded in
   * outgoing email HTML for external mail clients, so it can genuinely be
   * unavailable (no company upload AND the bundled fallback file — if for
   * some reason it's missing from this deployment — couldn't be read
   * either) — null means "omit the logo from this email/signature
   * entirely," never a broken-image URL. See resolveBranding's doc
   * comment for the exact fallback chain. */
  logoEmailUrl: string | null;
  /** The same logo made light (dark pixels white) for the dark header of an e-mail, as a data: URI. null/undefined when it is not possible or not suitable: callers then show logoEmailUrl on a light plate. */
  logoEmailOnDarkUrl?: string | null;
  logoWebUrl: string;
  logoIconUrl: string;
  signatureTemplate: string;
};

/** localhost, 127.0.0.1, [::1] and *.localhost: the only addresses that may be served over plain http (local development and the documented local production test). */
function isLoopbackHost(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

// Resolves the app's own base URL for building absolute links/images (email
// content has no "current page" to resolve a relative URL against, so this
// must never be relative). Prefers an explicitly configured APP_BASE_URL,
// then falls back to http://localhost:3000 (with a loud production warning),
// so APP_BASE_URL must be set to this deployment's real https:// origin.
// Exported so every customer-facing link (quote emails, booking emails,
// tracking pixels — see src/server/actions/quotes.ts and booking.ts) shares
// this one resolution chain instead of each hardcoding its own fallback,
// which is exactly how a customer-facing link previously ended up starting
// with http:// in a misconfigured environment: a duplicated, less-complete
// fallback that skipped the https upgrade and the warnings below.
export function resolveBaseUrl(): string {
  // Pass 36 — strips a trailing slash: every caller (getGmailRedirectUri(),
  // absoluteUrl(), and any future one) appends its own leading-slash path
  // directly onto this return value, so an operator setting
  // APP_BASE_URL="https://example.com/" (a common, easy copy-paste mistake)
  // previously produced a double-slash URL like
  // "https://example.com//api/auth/gmail/callback" — which does not match
  // the single-slash redirect URI actually registered in Google Cloud
  // Console, failing the "Connect Gmail" flow with a confusing
  // redirect_uri_mismatch for a purely cosmetic env-var typo. A bare
  // APP_BASE_URL="https://example.com" is unaffected either way.
  if (process.env.APP_BASE_URL) {
    const explicit = process.env.APP_BASE_URL.trim().replace(/\/+$/, "");
    // Real diagnosability gap found and fixed: the production warning below
    // only fires when NOTHING is set — but APP_BASE_URL takes priority over
    // everything else, so the far likelier misconfiguration (copying
    // this repo's own .env, which contains APP_BASE_URL="http://localhost:3000",
    // wholesale into the production environment) was accepted in silence. That
    // single value poisons everything derived from it: getGmailRedirectUri()
    // hands Google a localhost redirect_uri, so "Connect Gmail" either fails
    // with redirect_uri_mismatch or — worse, if localhost is also registered
    // on the same OAuth client for dev — bounces the user to their own
    // machine after consent, meaning production never receives the callback
    // and logs nothing at all. Customer-facing links and the booking page's
    // secure-context behaviour break the same way. Warned about explicitly
    // now, because this failure is otherwise completely invisible.
    if (process.env.NODE_ENV === "production" && !/^https:\/\//i.test(explicit)) {
      console.warn(
        `resolveBaseUrl(): NODE_ENV=production but APP_BASE_URL is not an https:// URL (got "${explicit}"). Gmail's OAuth redirect_uri, customer-facing links, and the booking page's secure-context behaviour are all derived from this value and will be broken. Set APP_BASE_URL to this deployment's real https:// origin.`
      );
    }
    // HTTPS is the only public protocol in production: a public host configured with http:// is used as https:// (every link, canonical tag, sitemap entry, OAuth redirect
    // and e-mail is built from this value), and the warning above says so. Only a loopback address (a local production build or smoke test) may stay on http.
    if (process.env.NODE_ENV === "production" && explicit.toLowerCase().startsWith("http://") && !isLoopbackHost(explicit)) {
      return "https://" + explicit.slice("http://".length);
    }
    return explicit;
  }
  if (process.env.NODE_ENV === "production") {
    // Every real deployment sets an explicit APP_BASE_URL, which is handled
    // above — reaching this branch in production means it is not set, so every
    // customer-facing link is about to be built as http://localhost:3000,
    // unreachable by any real customer/mail client. Surfaced loudly rather
    // than silently degrading, since this is exactly the misconfiguration
    // that produces "insecure connection" warnings on the booking page.
    console.warn(
      "resolveBaseUrl(): NODE_ENV=production but APP_BASE_URL is not set — falling back to http://localhost:3000. Customer-facing links will be broken/insecure. Set APP_BASE_URL to this deployment's real https:// URL."
    );
  }
  return "http://localhost:3000";
}

/**
 * The address a customer's quote link starts with.
 *
 *   PUBLIC_QUOTE_BASE_URL unset (the default)  ->  `<APP_BASE_URL>/quote`   (the CRM's own address, which every link ever sent already uses)
 *   PUBLIC_QUOTE_BASE_URL="https://example.com/quotes"  ->  that address: a link is that address, a slash and the token.
 *
 * Only the link handed to the customer (e-mails and the "Copy Quote Link" button) and the e-mail's opened-pixel (same origin as that link) use it. The CRM's own pages,
 * its sign-in, the Gmail callback and every old link keep the CRM address, and the old `/quote/<token>` pages keep working whatever this is set to. The value must stay UNSET until the public address
 * really reaches the CRM's quote pages (see docs/PUBLIC_QUOTE_URL.md): a link that points at an address that does not serve the quote is a broken link in a customer's inbox.
 *
 * Accepted: an https:// address (http:// only outside production) with no credentials, query or fragment. Anything else is ignored, loudly, and the default is used.
 */
export function resolvePublicQuoteBaseUrl(): string {
  const configured = process.env.PUBLIC_QUOTE_BASE_URL?.trim();
  if (configured) {
    const text = configured.replace(/\/+$/, "");
    let valid = false;
    try {
      const url = new URL(text);
      const secure = url.protocol === "https:" || (url.protocol === "http:" && process.env.NODE_ENV !== "production");
      valid = secure && !url.username && !url.password && !url.search && !url.hash && url.pathname.length > 0;
    } catch {
      valid = false;
    }
    if (valid) return text;
    console.error("resolvePublicQuoteBaseUrl(): PUBLIC_QUOTE_BASE_URL is not an https:// address without credentials, query or fragment; the CRM's own quote address is used instead.");
  }
  return `${resolveBaseUrl()}/quote`;
}

/** The link to give a customer for one quote. The token is the quote's existing secure token, unchanged. */
export function buildPublicQuoteUrl(token: string): string {
  return `${resolvePublicQuoteBaseUrl()}/${encodeURIComponent(token)}`;
}

/**
 * The address of the "customer opened the e-mail" pixel for one quote. It is on the SAME origin as the quote link the customer was given (the public address when
 * PUBLIC_QUOTE_BASE_URL is set, the CRM's own address otherwise), so a customer's e-mail never loads an image from a second, unrelated company domain. That origin must
 * therefore forward `/api/track/*` to the CRM exactly as it forwards `/quote/*` (docs/PUBLIC_QUOTE_URL.md).
 */
export function buildQuoteOpenPixelUrl(token: string): string {
  return `${new URL(resolvePublicQuoteBaseUrl()).origin}/api/track/quote-open/${encodeURIComponent(token)}`;
}

export function absoluteUrl(path: string): string {
  // Idempotent — a caller (e.g. a DB-configured logo URL already pointing
  // at an external CDN) may already hand us an absolute URL; never
  // double-prefix it.
  if (/^https?:\/\//i.test(path)) return path;
  const base = resolveBaseUrl();
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}
