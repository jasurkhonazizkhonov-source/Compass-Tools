import type { AccountRole } from "@/generated/prisma/client";
import { canViewContacts, canViewLeads, canViewTasks } from "@/lib/permissions";

// Ticketing Agent, Flight Expert and Marketing Agent have no Leads, Contacts or Tasks area (lib/permissions; the sidebar, proxy.ts and the pages enforce it for
// navigation). A Server Action is a network endpoint of its own, so each action of those areas says so too: record visibility alone is company-wide for some of
// these roles, because the quote and booking queues need it to be.
const AREAS = { leads: canViewLeads, contacts: canViewContacts, tasks: canViewTasks } as const;

export type SalesArea = keyof typeof AREAS;

export const salesAreaRefusal = (area: SalesArea) => `You are not authorized to work with ${area}`;

export function mayUseArea(actor: { role: AccountRole }, area: SalesArea): boolean {
  return AREAS[area](actor.role);
}

/** Throws for a signed-in role without the area. Nobody signed in is left to the record check that follows, which shows that caller nothing. */
export function assertAreaAccess(actor: { role: AccountRole } | null | undefined, area: SalesArea): void {
  if (actor && !mayUseArea(actor, area)) throw new Error(salesAreaRefusal(area));
}
