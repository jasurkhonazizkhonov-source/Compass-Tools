import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { LEAD_STATUS_META } from "@/lib/status-meta";
import { bookingVisibilityWhere, contactVisibilityWhere, leadVisibilityWhere, quoteVisibilityWhere, taskVisibilityWhere, type Viewer } from "@/server/visibility";

// Dashboard figures, scoped to what the viewer is allowed to open. This used to be a private function of the page that counted every lead in the database and listed
// the latest activity of every agent, whoever asked (docs/SECURITY_AUDIT_2026-12-19.md, V-01). Every query below merges the same visibility fragments the lists and
// detail pages use, so the dashboard cannot show a number or a customer name that the viewer could not reach by clicking through.

const LOST_STATUSES = ["NOT_INTERESTED", "BOOKED_ELSEWHERE", "LOW_BUDGET", "NO_RESPONSE"] as const;

export async function getDashboardData(viewer: NonNullable<Viewer>) {
  const leadWhere = leadVisibilityWhere(viewer);
  // An activity belongs to a lead, contact, quote or booking: it is visible exactly when one of those is, or when the viewer did it themselves.
  const activityWhere: Prisma.ActivityWhereInput = {
    OR: [
      { lead: leadWhere },
      { contact: contactVisibilityWhere(viewer) },
      { quote: quoteVisibilityWhere(viewer) },
      { booking: bookingVisibilityWhere(viewer) },
      { actorId: viewer.id },
    ],
  };
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);

  const [
    totalLeads,
    newLeads,
    statusGroups,
    cabinGroups,
    topDestinations,
    recentActivities,
    upcomingTasks,
    monthlyLeads,
  ] = await Promise.all([
    prisma.lead.count({ where: leadWhere }),
    prisma.lead.count({ where: { AND: [leadWhere, { createdAt: { gte: sevenDaysAgo } }] } }),
    prisma.lead.groupBy({ by: ["status"], where: leadWhere, _count: { _all: true } }),
    prisma.lead.groupBy({ by: ["cabinClass"], where: leadWhere, _count: { _all: true } }),
    // Real performance issue found and fixed: this used to be
    // `lead.findMany({ where: { arrivalAirportId: { not: null } }, select:
    // { arrivalAirport: ... } })` — loading a full row (joined to its
    // airport) for EVERY lead that has a destination, just to count them
    // down to a top-6 chart in JS. That's an unbounded query that grows
    // linearly with the total number of leads ever created, on a page
    // every CRM user loads by default. A groupBy does the exact same
    // counting/top-6 ranking in the database, returning at most 6 rows
    // regardless of how many leads exist — the actual airport city/iata
    // for those (at most) 6 ids is resolved separately below, a query
    // whose cost is bounded by the destination count, not the lead count.
    prisma.lead.groupBy({
      by: ["arrivalAirportId"],
      where: { AND: [leadWhere, { arrivalAirportId: { not: null } }] },
      _count: { _all: true },
      orderBy: { _count: { arrivalAirportId: "desc" } },
      take: 6,
    }),
    prisma.activity.findMany({
      where: activityWhere,
      orderBy: { createdAt: "desc" },
      take: 8,
      include: { actor: true, lead: { include: { contact: true } }, contact: true },
    }),
    prisma.task.findMany({
      where: { AND: [taskVisibilityWhere(viewer), { status: "PENDING", dueAt: { not: null } }] },
      orderBy: { dueAt: "asc" },
      take: 5,
      include: { lead: { include: { contact: true } }, contact: true },
    }),
    prisma.lead.findMany({
      where: { AND: [leadWhere, { createdAt: { gte: sixMonthsAgo } }] },
      select: { createdAt: true },
    }),
  ]);

  const statusCountMap = new Map(statusGroups.map((g) => [g.status, g._count._all]));
  const inProcess = statusCountMap.get("IN_PROCESS") ?? 0;
  const reached = statusCountMap.get("REACHED") ?? 0;
  const quoted = statusCountMap.get("QUOTED") ?? 0;
  const booked = statusCountMap.get("BOOKED") ?? 0;
  const lost = LOST_STATUSES.reduce((sum, s) => sum + (statusCountMap.get(s) ?? 0), 0);

  const statusChartData = statusGroups
    .map((g) => ({ status: LEAD_STATUS_META[g.status].label, count: g._count._all }))
    .sort((a, b) => b.count - a.count);

  const cabinChartData = cabinGroups.map((g) => ({
    name: g.cabinClass.replace("_", " "),
    value: g._count._all,
  }));

  // At most 6 rows, resolving the (already top-6-ranked) airport ids from
  // the groupBy above — bounded by destination count, never by lead count.
  const topAirportIds = topDestinations.map((d) => d.arrivalAirportId).filter((id): id is number => id !== null);
  const topAirports = topAirportIds.length
    ? await prisma.airport.findMany({ where: { id: { in: topAirportIds } }, select: { id: true, city: true, iata: true } })
    : [];
  const airportById = new Map(topAirports.map((a) => [a.id, a]));
  const destinationChartData = topDestinations
    .map((d) => {
      const airport = d.arrivalAirportId ? airportById.get(d.arrivalAirportId) : undefined;
      if (!airport) return null;
      return { destination: `${airport.city || airport.iata} (${airport.iata})`, count: d._count._all };
    })
    .filter((d): d is { destination: string; count: number } => d !== null);

  const monthBuckets: { month: string; count: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthBuckets.push({ month: d.toLocaleString("en-US", { month: "short" }), count: 0 });
  }
  for (const l of monthlyLeads) {
    const monthsAgo =
      (now.getFullYear() - l.createdAt.getFullYear()) * 12 + (now.getMonth() - l.createdAt.getMonth());
    const bucketIndex = 5 - monthsAgo;
    if (bucketIndex >= 0 && bucketIndex < 6) monthBuckets[bucketIndex].count++;
  }

  return {
    totalLeads,
    newLeads,
    inProcess,
    reached,
    quoted,
    booked,
    lost,
    statusChartData,
    cabinChartData,
    destinationChartData,
    recentActivities,
    upcomingTasks,
    monthBuckets,
  };
}
