import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentAccount } from "@/lib/dev-session";
import { getGoogleClientId } from "@/server/auth/google-config";
import { GoogleSignInButton } from "@/components/layout/google-sign-in-button";
import { CompassMark } from "@/components/brand/compass-mark";
import { PRODUCT_NAME } from "@/lib/company-config";
import { noIndexMetadata } from "@/lib/marketing/seo";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { SESSION_END_MESSAGES, isSessionEndReason } from "@/lib/session-token";
import { Users2, FileText, PlaneTakeoff, ShieldCheck } from "lucide-react";
import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL } from "@/lib/google-one-tap";

export const dynamic = "force-dynamic";

// The sign-in page is not a search destination: it is excluded from the sitemap and carries noindex (it stays crawlable so crawlers can
// read that directive; it is deliberately NOT disallowed in robots.txt).
export const metadata: Metadata = noIndexMetadata({
  title: `Sign In — ${PRODUCT_NAME}`,
  description: `Sign in to ${PRODUCT_NAME} with your Google account.`,
  path: "/login",
});

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

// Purely presentational copy for the branded panel — describes existing,
// real CRM capabilities (lead/quote/booking workflow, role-based
// permissions) rather than inventing anything. Never rendered on the
// authenticated side of the app; this file's only functional imports
// (getCurrentAccount, redirect, getGoogleClientId, GoogleSignInButton) are
// completely unchanged from before this redesign.
const VALUE_PROPS = [
  { icon: Users2, text: "Manage leads and customers in one place" },
  { icon: FileText, text: "Build and send professional fare quotes" },
  { icon: PlaneTakeoff, text: "Track bookings from quote to ticketing" },
  { icon: ShieldCheck, text: "Role-based access for your whole team" },
];

/**
 * Sign-in entry point — the only way into the CRM. Reached either directly
 * (a fresh browser with no session) or via src/proxy.ts's redirect for any
 * CRM route visited without a valid session. Distinct from /access-denied,
 * which is reserved for "Google authenticated successfully but the CRM
 * denied access" — this page is for "not signed in yet." ?reason=expired
 * (set only by proxy.ts, only for a session that genuinely passed its 24h
 * absolute lifetime) shows a specific message instead of the generic one —
 * every other path into this page (fresh browser, signed out, deactivated
 * account) keeps the plain "Sign in" copy.
 */
export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const current = await getCurrentAccount();
  if (current) {
    redirect("/dashboard");
  }
  // A deployment with no Google client configured must say so, not crash the sign-in page with a 500: nobody could then even read what is wrong.
  let googleClientId: string | null = null;
  try {
    googleClientId = getGoogleClientId();
  } catch {
    googleClientId = null;
  }
  // This request's CSP nonce (set by src/proxy.ts), handed to Google's script tag so it can pass it on to the styles it adds.
  let nonce: string | undefined;
  try {
    nonce = (await headers()).get("x-nonce") ?? undefined;
  } catch {
    nonce = undefined; // no request scope (only ever the case outside a real request): the script tag simply has no nonce
  }
  const sp = await searchParams;
  const expired = sp.reason === "expired";
  const endedReason = isSessionEndReason(sp.reason) ? sp.reason : null;

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      {/* Branded panel — hidden below lg, where the sign-in card alone
          carries the brand mark instead. Purely decorative/informational:
          no interactive or authentication logic lives here. */}
      <aside aria-label={`About ${PRODUCT_NAME}`} className="hidden lg:flex relative flex-col justify-between overflow-hidden bg-[#12233a] px-12 py-12 text-white">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{
            backgroundImage:
              "radial-gradient(circle at 15% 20%, rgba(212,162,78,0.25), transparent 45%), radial-gradient(circle at 85% 85%, rgba(255,255,255,0.08), transparent 50%)",
          }}
        />
        <Link
          href="/"
          className="relative flex w-fit items-center gap-3 rounded-lg outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#12233a]"
          aria-label={`${PRODUCT_NAME} home`}
        >
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/95 shadow-sm">
            <CompassMark className="h-8 w-8" />
          </div>
          <span className="text-lg font-semibold tracking-tight">{PRODUCT_NAME}</span>
        </Link>

        <div className="relative max-w-md space-y-8">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">
            Run your travel agency&apos;s entire workflow from one place.
          </h2>
          <ul className="space-y-4">
            {VALUE_PROPS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-sm text-white/85">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10">
                  <Icon className="h-4 w-4" aria-hidden />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-white/50">{PRODUCT_NAME} · Internal CRM</p>
      </aside>

      {/* Sign-in panel. Entrance motion is a single short fade/slide on the
          whole card (motion-safe only) — it never delays interaction: the
          Google button underneath is already fully rendered and clickable
          throughout the transition, which animates opacity/transform only. */}
      <div role="main" className="flex items-center justify-center bg-muted/30 px-4 py-16 sm:px-6">
        <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300 w-full max-w-sm space-y-8">
          <Link
            href="/"
            className="flex flex-col items-center rounded-lg text-center outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:hidden"
            aria-label={`${PRODUCT_NAME} home`}
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-white/95 shadow-sm">
              <CompassMark className="h-11 w-11" />
            </div>
            <span className="mt-3 text-base font-semibold tracking-tight text-foreground">{PRODUCT_NAME}</span>
          </Link>

          <div className="rounded-2xl border bg-background p-6 shadow-sm sm:p-8">
            <div className="space-y-2 text-center">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">Sign in</h1>
              {endedReason ? (
                <p role="status" className="text-sm text-muted-foreground" data-testid="session-ended-message">
                  {SESSION_END_MESSAGES[endedReason]}
                </p>
              ) : expired ? (
                <p className="text-sm text-muted-foreground">
                  Your session has expired for security reasons. Please sign in again.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  This area is for {PRODUCT_NAME} staff only. If you&apos;re a customer, please use the link from
                  your quote email.
                </p>
              )}
            </div>

            <div className="mt-6 flex justify-center">
              {googleClientId ? (
                <GoogleSignInButton clientId={googleClientId} cspNonce={nonce} />
              ) : (
                <p role="alert" className="text-center text-sm text-destructive" data-testid="google-not-configured">
                  Google sign-in is not configured on this server. Ask your administrator to set it up (GOOGLE_CLIENT_ID).
                </p>
              )}
            </div>

            {/* What Google shares, stated next to the sign-in controls and linked to the real documents. Google's own suggestion and account chooser show their own, official
                wording; this is the surrounding disclosure for this application. */}
            <p className="mt-5 text-center text-xs leading-relaxed text-muted-foreground" data-testid="google-disclosure">
              When you continue with Google, Google shares your name, email address and profile picture with {PRODUCT_NAME}. See the{" "}
              <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
                Privacy Policy
              </a>{" "}
              and{" "}
              <a href={TERMS_OF_SERVICE_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
                Terms of Service
              </a>
              .
            </p>
          </div>

          <p className="text-center text-xs text-muted-foreground">
            Trouble signing in? Contact your administrator.
          </p>
        </div>
      </div>
    </div>
  );
}
