/**
 * Same-origin check for a form posted by one of our public pages. Those pages set Referrer-Policy: no-referrer so a token never leaves in a Referer header - and a
 * browser then sends "Origin: null" even for a same-origin form post, so Origin alone cannot be the test. The browser's own, unforgeable Fetch-Metadata header is:
 * Sec-Fetch-Site must be same-origin (or none). When a client sends no Fetch-Metadata at all, fall back to Origin: absent or "null" is allowed (older browsers
 * send "null" from our own no-referrer page, and an opt-out must work for them; the token is what authorises it), a named origin must match the host.
 */
export function isSameOriginPost(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return true;
  try {
    return new URL(origin).host === (req.headers.get("host") ?? new URL(req.url).host);
  } catch {
    return false;
  }
}
