// A limit on quote-link lookups that FIND NOTHING, per client address. A customer with a working link never uses any of it, so a shared office is not slowed down by its own
// legitimate visits; an address that keeps presenting unknown or expired tokens is refused for the rest of the window. Guessing a token is hopeless anyway (32 random
// characters): this bounds the database work such attempts can cause. Like every public limiter it fails open: with no trusted client address, or if the counter cannot be
// read or written, the lookup proceeds.
import { headers } from "next/headers";
import { getClientIp } from "@/lib/request-ip";
import { safeErrorTag } from "@/lib/safe-error-log";
import { checkPublicRateLimitForKey, peekRateLimitForKey, RATE_LIMITS } from "@/server/security/rate-limit";

const ENDPOINT = "QUOTE_LINK_MISS";

async function clientAddress(): Promise<string | undefined> {
  try {
    return getClientIp(await headers());
  } catch {
    return undefined; // no request (a script, a test)
  }
}

export async function quoteLinkLookupAllowed(): Promise<boolean> {
  const ip = await clientAddress();
  if (!ip) return true;
  try {
    return (await peekRateLimitForKey(ip, ENDPOINT, RATE_LIMITS.QUOTE_LINK_MISSES)).allowed;
  } catch (err) {
    console.error(`[quote-link] RATE_LIMIT_CHECK_FAILED (${safeErrorTag(err)})`);
    return true;
  }
}

export async function recordQuoteLinkMiss(): Promise<void> {
  const ip = await clientAddress();
  if (!ip) return;
  try {
    await checkPublicRateLimitForKey(ip, ENDPOINT, RATE_LIMITS.QUOTE_LINK_MISSES);
  } catch (err) {
    console.error(`[quote-link] RATE_LIMIT_RECORD_FAILED (${safeErrorTag(err)})`);
  }
}
