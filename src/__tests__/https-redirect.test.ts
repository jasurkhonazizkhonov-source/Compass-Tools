import { describe, it, expect } from "vitest";
import nextConfig from "../../next.config";
import { CF_VISITOR_HTTP, HTTPS_UPGRADE_REDIRECT } from "@/lib/https-redirect";

// The application's backstop for plain-HTTP visitors (the primary control is Cloudflare's "Always Use HTTPS"). The behaviour on a running server is checked
// by the release procedure (docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md); here: what is configured, and exactly which CF-Visitor values match.

// Next.js anchors a `has` value: new RegExp("^" + value + "$").
const matches = (header: string) => new RegExp(`^${CF_VISITOR_HTTP}$`).test(header);

describe("HTTPS upgrade redirect", () => {
  it("is the application's only redirect rule, permanent, to the same host and path over https", async () => {
    expect(await nextConfig.redirects!()).toEqual([HTTPS_UPGRADE_REDIRECT]);
    expect(HTTPS_UPGRADE_REDIRECT).toMatchObject({ source: "/:path*", destination: "https://:host/:path*", permanent: true });
  });

  it("applies only when BOTH Cloudflare says the visitor used http and the host can be captured", () => {
    expect(HTTPS_UPGRADE_REDIRECT.has).toEqual([
      { type: "header", key: "cf-visitor", value: CF_VISITOR_HTTP },
      { type: "host", value: "(?<host>.*)" },
    ]);
  });

  it("matches Cloudflare's header for an http visitor", () => {
    expect(matches('{"scheme":"http"}')).toBe(true);
    expect(matches('{"other":1,"scheme":"http"}')).toBe(true);
  });

  it.each(['{"scheme":"https"}', "", "http", '{"scheme":"HTTPS"}', '{"proto":"http"}', '{"scheme": "https","x":"http"}'])("never matches %j, so an https visitor cannot loop", (value) => {
    expect(matches(value)).toBe(false);
  });
});
