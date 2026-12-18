import { notFound } from "next/navigation";
import { Clock, Mail, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CustomerHeader } from "@/components/customer/customer-header";
import { getExpiredQuoteNotice, type ExpiredQuoteNoticeData } from "@/server/queries/quotes";

/**
 * What a customer sees when the link they opened has expired: a clear explanation and a way to reach their travel agent, and nothing from the quote itself.
 * No price, itinerary, passenger or customer name is ever read for this page (see getExpiredQuoteNotice): an expired quote must not be shown as if it were current.
 * The wording says the itinerary is more than 15 days old; the supported expiry range in lib/quote-link.ts starts at 15 days (default 20), so the statement is always true.
 * A quote that already has a booking gets different wording: that link led to the customer's booking details, and "prices may have changed" would be wrong for it.
 */
export function ExpiredQuoteNotice({ data }: { data: ExpiredQuoteNoticeData }) {
  const contactEmail = data.agent?.email ?? null;
  const contactPhone = data.agent?.phone ?? data.companyPhone ?? null;
  const booked = data.hasBooking;
  const subject = encodeURIComponent(booked ? "Booking confirmation request" : "Updated flight quote request");
  return (
    <div className="min-h-screen bg-muted/30">
      <CustomerHeader subtitle="Flight quote" logoUrl={data.logoUrl} companyName={data.companyName} />
      <main className="max-w-2xl mx-auto px-4 py-10 sm:py-16">
        <div className="rounded-xl border bg-background p-6 sm:p-10 text-center space-y-5" data-testid="expired-quote-notice">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-warning/15 text-warning-foreground">
            <Clock className="h-7 w-7" aria-hidden="true" />
          </div>
          {booked ? (
            <>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">This link has expired</h1>
              <p className="text-sm sm:text-base text-muted-foreground">For your security, links to booking details stop working after a while.</p>
              <p className="text-sm sm:text-base text-muted-foreground">Please contact your travel agent for a copy of your booking confirmation.</p>
            </>
          ) : (
            <>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">Your flight quote has expired</h1>
              <p className="text-sm sm:text-base text-muted-foreground">
                It&apos;s been more than 15 days since this flight itinerary was prepared, and flight availability and prices may have changed.
              </p>
              <p className="text-sm sm:text-base text-muted-foreground">
                Please contact your travel agent to request an updated flight itinerary and the latest available pricing.
              </p>
            </>
          )}
          {contactEmail ? (
            <Button asChild size="lg" className="w-full sm:w-auto">
              <a href={`mailto:${contactEmail}?subject=${subject}`}>
                <Mail className="h-4 w-4" aria-hidden="true" /> Contact your travel agent
              </a>
            </Button>
          ) : null}
          {(data.agent?.fullName || contactPhone) && (
            <div className="text-sm text-muted-foreground space-y-1">
              {data.agent?.fullName && <p className="font-medium text-foreground">{data.agent.fullName}</p>}
              {contactPhone && (
                <p>
                  <a href={`tel:${contactPhone.replace(/[^+\d]/g, "")}`} className="inline-flex items-center gap-1.5 hover:text-foreground underline-offset-4 hover:underline">
                    <Phone className="h-3.5 w-3.5" aria-hidden="true" /> {contactPhone}
                  </a>
                </p>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground">For your security, the details of an expired quote are no longer shown.</p>
        </div>
      </main>
    </div>
  );
}

/**
 * The answer for a quote link that opened nothing. An EXPIRED link gets the notice above; an unknown, replaced or mistyped one gets the same plain "not available" page
 * as before, so nothing is revealed about tokens that never existed.
 */
export async function ExpiredQuoteOrNotFound({ token }: { token: string }) {
  const data = await getExpiredQuoteNotice(token);
  if (!data) notFound();
  return <ExpiredQuoteNotice data={data} />;
}
