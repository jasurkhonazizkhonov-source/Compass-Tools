import { BackLink } from "@/components/crm/back-link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { QuoteBuilder } from "@/components/quotes/quote-builder";
import { getCurrentAccount } from "@/lib/dev-session";
import { leadAccessForQuoting } from "@/server/visibility";
import { cleanSearchParams } from "@/lib/query-params";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function NewQuotePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = cleanSearchParams(await searchParams);
  const leadId = typeof sp.leadId === "string" ? sp.leadId : undefined;
  if (!leadId) notFound();

  const actor = await getCurrentAccount();
  const lead = await prisma.lead.findFirst({
    where: { id: leadId, ...leadAccessForQuoting(actor) },
    include: { contact: true, departureAirport: true, arrivalAirport: true },
  });
  if (!lead) notFound();

  return (
    <div className="space-y-5">
      <div>
        <BackLink href={`/leads/${lead.id}`} className="mb-2">Back to Lead</BackLink>
        <h1 className="text-2xl font-semibold tracking-tight">New Fare Quote</h1>
        <p className="text-sm text-muted-foreground mt-1">
          For {lead.contact.firstName} {lead.contact.lastName} · {lead.departureAirport?.iata ?? "?"} → {lead.arrivalAirport?.iata ?? "?"}
        </p>
      </div>

      <QuoteBuilder
        leadId={lead.id}
        defaultTripType={lead.tripType}
        defaultCabin={lead.cabinClass}
        defaultAdults={lead.adults}
        defaultChildren={lead.children}
        defaultInfants={lead.infants}
      />
    </div>
  );
}
