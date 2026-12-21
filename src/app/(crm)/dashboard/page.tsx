import Link from "next/link";
import { notFound } from "next/navigation";
import { formatCrmDateTime } from "@/lib/relative-time";
import {
  Users,
  UserPlus,
  PhoneCall,
  Loader2,
  FileText,
  PlaneTakeoff,
  XCircle,
  Activity as ActivityIcon,
  CalendarClock,
  ArrowRight,
} from "lucide-react";
import { StatCard } from "@/components/crm/stat-card";
import { EmptyState } from "@/components/crm/empty-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  LeadsByStatusChart,
  CabinClassChart,
  DestinationChart,
  MonthlyGrowthChart,
} from "@/components/crm/dashboard-charts";
import { LeadAcceptanceCard } from "@/components/layout/lead-acceptance-card";
import { getCurrentAccount } from "@/lib/dev-session";
import { canViewDashboard } from "@/lib/permissions";
import { getDashboardData } from "@/server/queries/dashboard";
import { getMyQueueStatus } from "@/server/queries/lead-queue";
import { isEmailRestricted } from "@/server/privacy/customer-email";
import { maskEmailsInText } from "@/lib/customer-email-mask";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // Authorize first, then query: a role that may not see the dashboard must not even cause the queries to run, and the data is always the viewer's own scope.
  const currentAccount = await getCurrentAccount();
  if (!currentAccount || !canViewDashboard(currentAccount.role)) notFound();
  const data = await getDashboardData({ id: currentAccount.id, role: currentAccount.role, companyId: currentAccount.companyId });
  const queueStatus = await getMyQueueStatus(currentAccount.id, currentAccount.companyId);
  // Customer-email privacy: the company-wide activity feed can quote an address ("Primary email updated to ..."); a viewer who may not see complete addresses sees it masked.
  const maskEmails = await isEmailRestricted(currentAccount);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-sm text-muted-foreground">Overview of leads, quotes, and bookings</p>
      </div>

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <LeadAcceptanceCard initialIsActive={queueStatus.isActive} initialPosition={queueStatus.position} />
      </div>

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4 2xl:grid-cols-7">
        <StatCard label="Total Leads" value={data.totalLeads} icon={Users} />
        <StatCard label="New Leads (7d)" value={data.newLeads} icon={UserPlus} tone="info" />
        <StatCard label="In Process" value={data.inProcess} icon={Loader2} tone="info" />
        <StatCard label="Reached" value={data.reached} icon={PhoneCall} tone="warning" />
        <StatCard label="Quoted" value={data.quoted} icon={FileText} tone="info" />
        <StatCard label="Booked" value={data.booked} icon={PlaneTakeoff} tone="success" />
        <StatCard label="Lost" value={data.lost} icon={XCircle} tone="destructive" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <LeadsByStatusChart data={data.statusChartData} />
        <CabinClassChart data={data.cabinChartData} />
        <DestinationChart data={data.destinationChartData} />
        <MonthlyGrowthChart data={data.monthBuckets} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="shadow-none">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">Recent Activity</CardTitle>
            <ActivityIcon className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            {data.recentActivities.length === 0 ? (
              <EmptyState icon={ActivityIcon} title="No activity yet" description="Actions across leads and quotes will show up here." />
            ) : (
              <ul className="space-y-4">
                {data.recentActivities.map((a) => (
                  <li key={a.id} className="flex gap-3 text-sm">
                    <div className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                    <div className="min-w-0">
                      <p className="leading-snug">
                        {maskEmails ? maskEmailsInText(a.description) : a.description}
                        {(a.lead?.contact || a.contact) && (
                          <Link
                            href={a.lead ? `/leads/${a.lead.id}` : `/contacts/${a.contact?.id}`}
                            className="ml-1 font-medium text-primary hover:underline"
                          >
                            {(a.lead?.contact ?? a.contact)?.firstName} {(a.lead?.contact ?? a.contact)?.lastName}
                          </Link>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {a.actor?.fullName ?? "System"} · {formatCrmDateTime(a.createdAt)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">Upcoming Follow-ups</CardTitle>
            <CalendarClock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            {data.upcomingTasks.length === 0 ? (
              <EmptyState icon={CalendarClock} title="No follow-ups scheduled" description="Tasks with due dates will show up here." />
            ) : (
              <ul className="space-y-3">
                {data.upcomingTasks.map((t) => {
                  const person = t.lead?.contact ?? t.contact;
                  return (
                    <li key={t.id} className="flex items-center justify-between gap-3 text-sm">
                      <div className="min-w-0">
                        <p className="font-medium truncate">{t.title}</p>
                        {person && (
                          <p className="text-xs text-muted-foreground truncate">
                            {person.firstName} {person.lastName}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs text-muted-foreground">
                          {t.dueAt && formatCrmDateTime(t.dueAt)}
                        </span>
                        {t.lead && (
                          <Link href={`/leads/${t.lead.id}`} aria-label={`Open the lead for task: ${t.title}`} className="inline-flex size-8 items-center justify-center rounded-md border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 max-md:size-10">
                            <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                          </Link>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
