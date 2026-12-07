"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatCrmDateTime } from "@/lib/relative-time";
import { Bell, CheckCheck, AlertTriangle, Clock, UserPlus, UserMinus, Eye, Mail, Inbox, HeartPulse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fetchMyNotifications, markNotificationRead, markAllNotificationsRead } from "@/server/actions/notifications";
import { cn } from "@/lib/utils";
import { useSharedPoll } from "@/lib/use-shared-poll";
import { inquiryDetailPath } from "@/lib/inquiry-source";
import type { InquirySource } from "@/generated/prisma/client";

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  readAt: Date | null;
  createdAt: Date;
  task: { id: string; title: string; status: string } | null;
  lead: { id: string; contact: { firstName: string; lastName: string } } | null;
  quote: { id: string; quoteNumber: string } | null;
  contactInquiry: { id: string; source: InquirySource } | null;
};

const QUOTE_NOTIFICATION_TYPES = new Set(["QUOTE_READ", "QUOTE_VIEWED", "QUOTE_SIGNED"]);

const POLL_INTERVAL_MS = 30_000;
// A hidden leader tab has nobody watching the bell.
const HIDDEN_POLL_INTERVAL_MS = 60_000;

export function NotificationBell({ accountId }: { accountId: string | undefined }) {
  const router = useRouter();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isPending, startTransition] = useTransition();

  useSharedPoll({
    key: `notifications:${accountId ?? ""}`,
    enabled: !!accountId,
    fetcher: fetchMyNotifications,
    onData: (result) => {
      setItems(result.items);
      setUnreadCount(result.unreadCount);
    },
    visibleIntervalMs: POLL_INTERVAL_MS,
    hiddenIntervalMs: HIDDEN_POLL_INTERVAL_MS,
  });

  if (!accountId) return null;

  function openNotification(n: NotificationItem) {
    startTransition(async () => {
      if (!n.readAt) await markNotificationRead(n.id);
      if (n.task) router.push(`/tasks/${n.task.id}`);
      else if (n.quote) router.push(`/quotes/${n.quote.id}`);
      else if (n.lead) router.push(`/leads/${n.lead.id}`);
      // Opens the inquiry in the section it BELONGS to (its own source), never
      // assumed from the notification type alone.
      else if (n.contactInquiry) router.push(inquiryDetailPath(n.contactInquiry.source, n.contactInquiry.id));
      // NEW_SUBSCRIBER has no per-row detail page to link to — the
      // Subscriptions list itself is "the appropriate section".
      else if (n.type === "NEW_SUBSCRIBER") router.push("/subscriptions");
      // A System Health alert (Admin-only) — the "Review System Health" action.
      else if (n.type === "SYSTEM_HEALTH") router.push("/system-health");
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          // The unread-count badge below is a purely visual overlay — a
          // screen-reader user with a static "Notifications" label would
          // get no equivalent of what a sighted user sees at a glance.
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
        >
          <Bell className="h-4.5 w-4.5" />
          {unreadCount > 0 && (
            <Badge aria-hidden="true" className="absolute -top-1 -right-1 h-4.5 min-w-4.5 px-1 justify-center text-[10px] rounded-full bg-destructive text-white dark:text-black border-0">
              {unreadCount > 9 ? "9+" : unreadCount}
            </Badge>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)] max-h-96 overflow-y-auto">
        <div className="flex items-center justify-between px-2 py-1">
          <DropdownMenuLabel className="p-0 text-xs text-muted-foreground">Notifications</DropdownMenuLabel>
          {unreadCount > 0 && (
            // A menu item (not a bare button): a menu may only contain menu items, and this way the arrow keys reach it too.
            <DropdownMenuItem
              className="h-6 gap-1 px-2 text-xs font-medium"
              disabled={isPending}
              onSelect={(e) => {
                e.preventDefault(); // keep the menu open
                startTransition(async () => {
                  await markAllNotificationsRead();
                  setItems((prev) => prev.map((i) => ({ ...i, readAt: i.readAt ?? new Date() })));
                  setUnreadCount(0);
                });
              }}
            >
              <CheckCheck className="h-3 w-3" /> Mark all read
            </DropdownMenuItem>
          )}
        </div>
        <DropdownMenuSeparator />
        {items.length === 0 ? (
          // A menu must contain menu items, so the empty state is one (disabled, but at full contrast).
          <DropdownMenuItem disabled className="justify-center px-2 py-6 text-center text-xs text-muted-foreground data-[disabled]:opacity-100">
            No notifications yet.
          </DropdownMenuItem>
        ) : (
          items.map((n) => (
            <DropdownMenuItem
              key={n.id}
              onSelect={() => openNotification(n)}
              className={cn("flex items-start gap-2 py-2 whitespace-normal", !n.readAt && "bg-primary/5")}
            >
              {n.type === "TASK_OVERDUE" ? (
                <AlertTriangle className="h-3.5 w-3.5 text-destructive shrink-0 mt-0.5" />
              ) : n.type === "LEAD_ASSIGNED" ? (
                <UserPlus className="h-3.5 w-3.5 text-success shrink-0 mt-0.5" />
              ) : n.type === "LEAD_REASSIGNED" ? (
                <UserMinus className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
              ) : QUOTE_NOTIFICATION_TYPES.has(n.type) ? (
                <Eye className="h-3.5 w-3.5 text-info shrink-0 mt-0.5" />
              ) : n.type === "NEW_INQUIRY" || n.type === "NEW_CRM_INQUIRY" ? (
                <Inbox className="h-3.5 w-3.5 text-info shrink-0 mt-0.5" />
              ) : n.type === "SYSTEM_HEALTH" ? (
                <HeartPulse className="h-3.5 w-3.5 text-destructive shrink-0 mt-0.5" />
              ) : n.type === "NEW_SUBSCRIBER" ? (
                <Mail className="h-3.5 w-3.5 text-success shrink-0 mt-0.5" />
              ) : (
                <Clock className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <p className={cn("text-sm leading-snug", !n.readAt && "font-medium")}>{n.title}</p>
                {n.body && <p className="text-xs text-muted-foreground">{n.body}</p>}
                <p className="text-[11px] text-muted-foreground mt-0.5">{formatCrmDateTime(n.createdAt)}</p>
              </div>
              {!n.readAt && <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0 mt-1.5" />}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
