import Link from "next/link";
import type { QuoteStatus } from "@/generated/prisma/client";
import { StatusBadge } from "@/components/crm/status-badge";
import { SignedAmount } from "@/components/quotes/signed-amount";
import type { SignedAmountInput } from "@/lib/signed-amount";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QUOTE_STATUS_META } from "@/lib/status-meta";
import { formatMoney } from "@/lib/currency";
import { getPassengerCount } from "@/lib/passengers";
import { formatExactDateTime } from "@/lib/relative-time";

export type LeadQuoteRow = {
  id: string;
  quoteNumber: string;
  status: QuoteStatus;
  currency: string;
  total: SignedAmountInput["usd"];
  adults: number;
  children: number;
  infants: number;
  sentAt: Date | null;
  viewedAt: Date | null;
  signedAt: Date | null;
  itinerary: { segments: Array<{ departureAirport: { iata: string }; arrivalAirport: { iata: string } }> } | null;
  booking: { totalAmount: SignedAmountInput["signed"] } | null;
  agent: { fullName: string } | null;
};

/**
 * Every quote of one lead, newest first, with what an agent needs to tell them apart without opening each: number, route, passengers, total, status and the exact
 * moments it was sent, viewed and signed. The route is the first flight of the itinerary, the same one the Quotes list shows. Only real values: a moment that has not
 * happened is a dash. The quote number opens the quote inside the CRM (not the customer's page).
 */
export function LeadQuoteHistory({ quotes }: { quotes: LeadQuoteRow[] }) {
  return (
    <div className="rounded-md border overflow-x-auto" data-testid="lead-quote-history">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Quote</TableHead>
            <TableHead>Route</TableHead>
            <TableHead className="text-right">Passengers</TableHead>
            <TableHead>Total</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Sent</TableHead>
            <TableHead>Viewed</TableHead>
            <TableHead>Signed</TableHead>
            <TableHead>Agent</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {quotes.map((q) => {
            const meta = QUOTE_STATUS_META[q.status];
            const seg = q.itinerary?.segments[0];
            return (
              <TableRow key={q.id} className="hover:bg-muted/40">
                <TableCell>
                  <Link href={`/quotes/${q.id}`} className="font-medium whitespace-nowrap rounded-sm hover:underline hover:text-primary focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                    {q.quoteNumber}
                  </Link>
                </TableCell>
                <TableCell className="text-sm whitespace-nowrap">{seg ? `${seg.departureAirport.iata} → ${seg.arrivalAirport.iata}` : "—"}</TableCell>
                <TableCell className="text-sm text-right tabular-nums">{getPassengerCount(q)}</TableCell>
                <TableCell className="text-sm whitespace-nowrap">
                  {/* Signed: what the customer signed, in their currency (and in USD). Not yet signed: the quote's USD total. */}
                  {q.booking ? (
                    <SignedAmount amount={{ currency: q.currency, signed: q.booking.totalAmount, usd: q.total }} />
                  ) : (
                    <span className="tabular-nums">{formatMoney(Number(q.total.toString()), "USD")} <span className="text-[11px] text-muted-foreground">USD</span></span>
                  )}
                </TableCell>
                <TableCell>
                  <StatusBadge label={meta.label} tone={meta.tone} />
                </TableCell>
                <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{formatExactDateTime(q.sentAt)}</TableCell>
                <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{formatExactDateTime(q.viewedAt)}</TableCell>
                <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{formatExactDateTime(q.signedAt)}</TableCell>
                <TableCell className="text-sm text-muted-foreground whitespace-nowrap">{q.agent?.fullName ?? "—"}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
