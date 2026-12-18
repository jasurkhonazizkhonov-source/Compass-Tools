import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { getQuoteByToken } from "@/server/queries/quotes";
import { ExpiredQuoteOrNotFound } from "@/components/customer/expired-quote-notice";
import { BookingFlow } from "@/components/booking/booking-flow";
import { CustomerHeader } from "@/components/customer/customer-header";
import { getCompanyForContactId } from "@/server/queries/company";
import { isExchangeRateMissing, isSupportedCurrency } from "@/lib/currency";
import { isQuoteBookable } from "@/lib/exchange-proposal";
import { maskCustomerEmail } from "@/lib/customer-email-mask";
import { maskCustomerPhone } from "@/lib/customer-phone-mask";

export const dynamic = "force-dynamic";
// Server Actions inherit their time limit from the page they are used on —
// submitBooking (Finish Booking) runs under this page. See quote/layout.tsx.
export const maxDuration = 60;

// The browser tab names the travel company, as the quote page does; any failure falls back to the layout's neutral title.
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  try {
    const { token } = await params;
    const quote = await getQuoteByToken(token);
    if (!quote) return {};
    const company = await getCompanyForContactId(quote.contactId);
    return { title: `Your Flight Quote | ${company.name}` };
  } catch {
    return {};
  }
}

export default async function BookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const quote = await getQuoteByToken(token);
  if (!quote) return <ExpiredQuoteOrNotFound token={token} />;
  if (quote.status === "CANCELED") notFound();
  // Pass 26 §2 — same allow-list submitBooking itself enforces (see its own
  // doc comment) — a superseded/disapproved/not-yet-sent quote's booking
  // form must never even render, not merely reject on final submit. Routes
  // back to the main quote page (not notFound()) so the customer sees the
  // correct contextual message (e.g. "replaced by a newer proposal") rather
  // than a bare 404. A quote already carrying a Booking is handled
  // separately just below — this only concerns a quote that was never
  // eligible to begin with.
  if (!quote.booking && !isQuoteBookable(quote.status)) {
    redirect(`/quote/${token}`);
  }
  // Already signed — never show the form again for a resubmission attempt
  // (submitBooking() itself also blocks this server-side), and never a
  // bare 404 for a customer who bookmarks/reloads this URL after signing.
  // Determined server-side from the quote's own booking relation, not any
  // frontend/session state, and reuses the existing confirmation page
  // (which already carries the "we're working on ticket issuance" copy
  // and current status) rather than inventing a second "already signed"
  // surface.
  //
  // Exception: a cancellation in progress — defense-in-depth for a
  // bookmarked/reloaded `/book` URL (the normal flow no longer links here
  // at all during a cancellation; see quote/[token]/page.tsx's own
  // "Confirm Cancellation" panel). submitBooking() would reject this
  // outright anyway (Booking.quoteId is unique and this quote's Booking
  // already exists), and /confirmation has zero cancellation awareness —
  // so route back to the main quote page instead, which correctly shows
  // the current cancellation state.
  if (quote.booking) {
    const cancellationInProgress = quote.status === "CANCELLATION_APPROVED" || quote.status === "CANCELLATION_FORM_SENT" || quote.status === "CANCELLATION_SUBMITTED";
    redirect(cancellationInProgress ? `/quote/${token}` : `/quote/${token}/confirmation`);
  }

  // Every lookup below depends only on values already in hand (the token /
  // quote.contactId), so they run together instead of one after another:
  // this page used to spend ~8 sequential database round trips before it
  // could render, which on a high-latency database link is several seconds
  // of blank screen for the customer. ("Customer opened the booking form" is no longer written here: the form records it on the customer's first interaction, so a
  // scanner or link preview that only fetches this page leaves no trace in the activity timeline.)
  // Nothing from the customer's earlier bookings (travellers, identity numbers, addresses, saved cards) is loaded here: whoever holds the link would receive it.
  // Returning it needs the customer to prove control of their e-mail address first, which this page does not do.
  const company = await getCompanyForContactId(quote.contactId);

  const segments = quote.itinerary?.segments ?? [];
  const originalSegments = quote.originalQuote?.itinerary?.segments ?? [];
  const cancelledSegmentIds = new Set(quote.cancellationRequests.flatMap((r) => r.segmentIds));
  const cancellationFee = quote.cancellationRequests.find((r) => r.cancellationFee != null)?.cancellationFee;
  // Without a rate there is no honest price to show or sign (submitBooking refuses it too).
  if (isExchangeRateMissing(quote.currency, quote.exchangeRate ? Number(quote.exchangeRate) : null)) {
    return (
      <div className="min-h-screen bg-muted/30">
        <CustomerHeader subtitle="Complete your booking" maxWidth="max-w-6xl" logoUrl={company.logoWebUrl} companyName={company.name} />
        <main className="max-w-6xl mx-auto px-4 py-8">
          <div className="rounded-xl border bg-background p-6 sm:p-8 space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">This quote needs a correction</h1>
            <p className="text-sm text-muted-foreground">Its price can&apos;t be shown yet, so it can&apos;t be booked online. Please contact your travel agent for an updated quote.</p>
          </div>
        </main>
      </div>
    );
  }
  return (
    <div className="min-h-screen bg-muted/30">
      <CustomerHeader subtitle="Complete your booking" maxWidth="max-w-6xl" logoUrl={company.logoWebUrl} companyName={company.name} />

      <main className="max-w-6xl mx-auto px-4 py-8 space-y-6">
        <div className="rounded-xl border bg-background p-6 sm:p-8 space-y-1.5">
          <p className="text-sm text-muted-foreground">Hi {quote.contact.firstName},</p>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{quote.originalQuoteId ? "Proposed Itinerary Exchange" : "Your flight quote is ready"}</h1>
          <p className="text-sm text-muted-foreground">
            Prepared for <span className="font-medium text-foreground">{quote.contact.firstName} {quote.contact.lastName}</span> · {quote.adults + quote.children + quote.infants} passenger{quote.adults + quote.children + quote.infants === 1 ? "" : "s"}
          </p>
          {quote.originalQuoteId && (
            <p className="text-sm text-warning-foreground bg-warning/15 border border-warning/30 rounded-md px-3 py-2 mt-2">
              This is <strong>not a new booking</strong> — it&apos;s a proposed exchange for your existing itinerary. Please review your original itinerary alongside the proposed replacement below.
            </p>
          )}
          <p className="flex items-center gap-1.5 pt-1 text-[11px] text-muted-foreground">
            <ShieldCheck className="h-3 w-3" aria-hidden="true" /> Secure, unique link — please don&apos;t forward this page
          </p>
        </div>

        <BookingFlow
          token={token}
          segments={segments}
          originalSegments={originalSegments}
          cancelledSegmentIds={cancelledSegmentIds}
          exchangeFee={quote.exchangeFee != null ? Number(quote.exchangeFee) : null}
          fareDifference={quote.fareDifference != null ? Number(quote.fareDifference) : null}
          cancellationFee={cancellationFee != null ? Number(cancellationFee) : null}
          adults={quote.adults}
          childrenCount={quote.children}
          infants={quote.infants}
          adultPrice={Number(quote.adultPrice)}
          childPrice={Number(quote.childPrice)}
          infantPrice={Number(quote.infantPrice)}
          taxes={Number(quote.taxes)}
          serviceFee={Number(quote.serviceFee)}
          currency={isSupportedCurrency(quote.currency) ? quote.currency : "USD"}
          exchangeRate={quote.exchangeRate ? Number(quote.exchangeRate) : 1}
          contactFirstName={quote.contact.firstName}
          // Only masked copies reach the browser; "on file" tells the form that a blank field means "use the one on file" (the server fills it in).
          contactPhone={maskCustomerPhone(quote.contact.primaryPhone)}
          contactEmail={maskCustomerEmail(quote.contact.primaryEmail)}
          contactPhoneOnFile={!!quote.contact.primaryPhone?.trim()}
          contactEmailOnFile={!!quote.contact.primaryEmail?.trim()}
          companyName={company.name}
          companyPhone={company.phone}
          companyWebsite={company.website}
        />
      </main>
    </div>
  );
}
