import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { Users } from "lucide-react";
import { getLeads } from "@/server/queries/leads";
import { PaginationControls } from "@/components/crm/pagination-controls";
import { listLeadEligibleAgents } from "@/server/queries/reference-data";
import { getCurrentAccount } from "@/lib/dev-session";
import { canBulkDeleteLeadsAndContacts, canBulkEnrollInSequence, canReassignLeads, canViewAllRecords, canViewLeads } from "@/lib/permissions";
import { getApplicableSequences } from "@/server/queries/sequences";
import { BulkActionBar, BulkRowCheckbox, BulkSelectAllCheckbox, BulkSelectionProvider } from "@/components/crm/bulk-selection";
import { LeadFilters } from "@/components/leads/lead-filters";
import { NewLeadDialog } from "@/components/leads/new-lead-dialog";
import { LeadStatusSelect } from "@/components/leads/lead-status-select";
import { LeadRowActions } from "@/components/leads/lead-row-actions";
import { DuplicateMark } from "@/components/leads/duplicate-mark";
import { visibleOriginalIds } from "@/server/queries/lead-duplicates";
import { StatusBadge } from "@/components/crm/status-badge";
import { EmptyState } from "@/components/crm/empty-state";
import { PRIORITY_META } from "@/lib/status-meta";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatPhoneInternational } from "@/lib/phone";
import { redirectToValidPageIfNeeded } from "@/lib/pagination";
import { formatCrmDateTime } from "@/lib/relative-time";
import { leadRouteLabel } from "@/lib/lead-itinerary";
import { cabinClassLabel, tripTypeLabel } from "@/lib/flight-labels";
import { cleanSearchParams, pickOne, resolvePage } from "@/lib/query-params";
import { LeadStatus, CabinClass, TripType, LeadSource } from "@/generated/prisma/enums";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function LeadsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = cleanSearchParams(await searchParams);
  const page = resolvePage(sp.page);
  const pageSize = typeof sp.pageSize === "string" ? Number(sp.pageSize) : undefined;

  const currentAccount = await getCurrentAccount();
  if (!canViewLeads(currentAccount?.role)) notFound();
  const viewer = currentAccount ? { id: currentAccount.id, role: currentAccount.role, companyId: currentAccount.companyId } : null;
  const canReassign = canReassignLeads(currentAccount?.role);
  const canFilterByOtherAgents = canViewAllRecords(currentAccount?.role);
  // Checkbox selection exists for its two bulk actions: "Add to sequence" (anyone who may enroll a lead in a sequence) and "Delete"
  // (Admin only). Both are re-checked on the server; these flags only decide what is drawn.
  const canBulkEnroll = canBulkEnrollInSequence(currentAccount?.role, "leads");
  const canBulkDelete = canBulkDeleteLeadsAndContacts(currentAccount?.role);
  const showSelection = canBulkEnroll || canBulkDelete;

  const [{ leads, total, pageCount, pageSize: effectivePageSize }, agents, bulkSequences] = await Promise.all([
    getLeads({
      q: typeof sp.q === "string" ? sp.q : undefined,
      status: pickOne(sp.status, LeadStatus) ? [pickOne(sp.status, LeadStatus)!] : undefined,
      // The `?agent=` filter only ever narrows within a viewer's own
      // visibility scope — a restricted viewer can't use it to widen past
      // their own leads (leadVisibilityWhere already enforces that
      // server-side regardless), but there's no point sending a
      // now-meaningless param through for them either.
      agentId: canFilterByOtherAgents && typeof sp.agent === "string" ? sp.agent : undefined,
      cabinClass: pickOne(sp.cabin, CabinClass),
      tripType: pickOne(sp.trip, TripType),
      source: pickOne(sp.source, LeadSource),
      page,
      pageSize,
      viewer,
    }),
    currentAccount ? listLeadEligibleAgents(currentAccount.companyId) : Promise.resolve([]),
    canBulkEnroll && viewer ? getApplicableSequences(viewer) : Promise.resolve([]),
  ]);
  redirectToValidPageIfNeeded(sp, "/leads", page, pageCount);
  // The originals of this page's possible duplicates that the viewer may open (the mark is shown to everyone; the link only where it leads somewhere).
  const openableOriginals = await visibleOriginalIds(leads.flatMap((lead) => (lead.possibleDuplicateOfId ? [lead.possibleDuplicateOfId] : [])), viewer);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Leads</h1>
          <p className="text-sm text-muted-foreground">{total} lead{total === 1 ? "" : "s"}</p>
        </div>
        <NewLeadDialog agents={agents} currentAccountId={currentAccount?.id} canAssignOthers={canReassign} />
      </div>

      <LeadFilters agents={agents} />

      {leads.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No leads found"
          description="Try adjusting your filters, or create a new lead to get started."
        />
      ) : (
        <BulkSelectionProvider kind="leads" pageIds={leads.map((l) => l.id)}>
          {showSelection && <BulkActionBar canEnroll={canBulkEnroll} canDelete={canBulkDelete} sequences={bulkSequences} />}
          {/* Tablet/desktop: the table. The actions column is pinned to the right
              edge, so Call / Email / Reassign stay visible however far the
              other columns have to scroll. */}
          <div className="hidden md:block rounded-lg border bg-card overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {showSelection && (
                    <TableHead className="w-px pr-0">
                      <BulkSelectAllCheckbox />
                    </TableHead>
                  )}
                  <TableHead>Customer</TableHead>
                  <TableHead>Route</TableHead>
                  <TableHead>Trip type</TableHead>
                  <TableHead>Cabin class</TableHead>
                  <TableHead>Travel Date</TableHead>
                  <TableHead>Agent</TableHead>
                  <TableHead>Priority</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead className="hidden 2xl:table-cell">Created</TableHead>
                  <TableHead className="sticky right-0 z-10 w-px bg-card shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.25)]">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leads.map((lead) => {
                  const priority = PRIORITY_META[lead.priority];
                  const customerName = `${lead.contact.firstName} ${lead.contact.lastName}`;
                  return (
                    <TableRow key={lead.id} className="group hover:bg-muted/40">
                      {showSelection && (
                        <TableCell className="w-px pr-0">
                          <BulkRowCheckbox id={lead.id} label={customerName} />
                        </TableCell>
                      )}
                      <TableCell className="max-w-[200px]">
                        <Link href={`/leads/${lead.id}`} className="block w-fit max-w-full truncate font-medium hover:underline hover:text-primary" title={customerName}>
                          {customerName}
                        </Link>
                        <DuplicateMark originalId={lead.possibleDuplicateOfId} openable={openableOriginals} />
                        <p className="truncate text-xs text-muted-foreground">
                          {lead.contact.primaryEmail || (lead.contact.primaryPhone ? formatPhoneInternational(lead.contact.primaryPhone) : null)}
                        </p>
                      </TableCell>
                      <TableCell className="max-w-[176px] truncate text-sm whitespace-nowrap" title={leadRouteLabel(lead)}>
                        {leadRouteLabel(lead)}
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{tripTypeLabel(lead.tripType)}</TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{cabinClassLabel(lead.cabinClass)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {lead.departureDate ? format(lead.departureDate, "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{lead.assignedAgent?.fullName ?? <span className="text-muted-foreground">Unassigned</span>}</TableCell>
                      <TableCell>
                        <StatusBadge label={priority.label} tone={priority.tone} className="text-sm" />
                      </TableCell>
                      <TableCell>
                        <LeadStatusSelect leadId={lead.id} status={lead.status} badgeClassName="text-sm" viewerRole={currentAccount?.role} />
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap" title={`Updated ${format(lead.updatedAt, "MMM d, yyyy h:mm a")} · Created ${format(lead.createdAt, "MMM d, yyyy h:mm a")}`}>
                        {formatCrmDateTime(lead.updatedAt)}
                      </TableCell>
                      <TableCell className="hidden text-sm text-muted-foreground whitespace-nowrap 2xl:table-cell">
                        {formatCrmDateTime(lead.createdAt)}
                      </TableCell>
                      <TableCell className="sticky right-0 z-10 w-px bg-card group-hover:bg-[color-mix(in_srgb,var(--muted)_40%,var(--card))] shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.25)]">
                        <LeadRowActions
                          leadId={lead.id}
                          customerName={customerName}
                          phone={lead.contact.primaryPhone}
                          email={lead.contact.primaryEmail}
                          emailRecipientId={`primary:${lead.contact.id}`}
                          assignedAgentId={lead.assignedAgentId}
                          assignedAgentName={lead.assignedAgent?.fullName ?? null}
                          agents={agents}
                          viewerRole={currentAccount?.role}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {/* Phones: one card per lead — no horizontal scrolling, and the same
              three actions (labelled, because touch screens have no tooltips). */}
          <ul className="space-y-3 md:hidden">
            {leads.map((lead) => {
              const priority = PRIORITY_META[lead.priority];
              const customerName = `${lead.contact.firstName} ${lead.contact.lastName}`;
              return (
                <li key={lead.id} className="rounded-lg border bg-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    {showSelection && (
                      <div className="pt-0.5">
                        <BulkRowCheckbox id={lead.id} label={customerName} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      {/* Inline inside a block: only the words are clickable, also when a long name wraps. */}
                      <div>
                        <Link href={`/leads/${lead.id}`} className="break-words font-medium hover:underline hover:text-primary">
                          {customerName}
                        </Link>
                      </div>
                      <DuplicateMark originalId={lead.possibleDuplicateOfId} openable={openableOriginals} />
                      <p className="break-all text-xs text-muted-foreground">
                        {lead.contact.primaryEmail || (lead.contact.primaryPhone ? formatPhoneInternational(lead.contact.primaryPhone) : null)}
                      </p>
                    </div>
                    <StatusBadge label={priority.label} tone={priority.tone} className="shrink-0 text-xs" />
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <div>
                      <dt className="text-xs text-muted-foreground">Route</dt>
                      <dd className="break-words">{leadRouteLabel(lead)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Trip type</dt>
                      <dd>{tripTypeLabel(lead.tripType)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Cabin class</dt>
                      <dd>{cabinClassLabel(lead.cabinClass)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Travel date</dt>
                      <dd>{lead.departureDate ? format(lead.departureDate, "MMM d, yyyy") : "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Agent</dt>
                      <dd className="break-words">{lead.assignedAgent?.fullName ?? <span className="text-muted-foreground">Unassigned</span>}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Updated</dt>
                      <dd>{formatCrmDateTime(lead.updatedAt)}</dd>
                    </div>
                  </dl>
                  <div className="flex flex-wrap items-end justify-between gap-3 border-t pt-3">
                    <LeadStatusSelect leadId={lead.id} status={lead.status} badgeClassName="text-sm" viewerRole={currentAccount?.role} />
                    <LeadRowActions
                      variant="labeled"
                      leadId={lead.id}
                      customerName={customerName}
                      phone={lead.contact.primaryPhone}
                      email={lead.contact.primaryEmail}
                          emailRecipientId={`primary:${lead.contact.id}`}
                      assignedAgentId={lead.assignedAgentId}
                      assignedAgentName={lead.assignedAgent?.fullName ?? null}
                      agents={agents}
                      viewerRole={currentAccount?.role}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </BulkSelectionProvider>
      )}

      <PaginationControls page={page} pageCount={pageCount} total={total} pageSize={effectivePageSize} />
    </div>
  );
}
