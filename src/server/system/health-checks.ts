// The System Health check catalogue. Every check answers ONE question and
// returns one of four states:
//   HEALTHY  — working, or intentionally not in use (an OPTIONAL feature that
//              is simply not configured is HEALTHY with a note, never a fault)
//   WARNING  — degraded or needs attention, but customers are not blocked
//   CRITICAL — a core flow is broken or blocked
//   UNKNOWN  — the check itself could not run (never silently "fine")
//
// Hard rules:
//   - NEVER return a secret, key, connection string, host, user, SQL text or
//     stack trace. Configuration is reported only as Configured / Missing /
//     Invalid, and failures only by a short safe category (safeErrorTag).
//   - Read-only. Nothing here writes to business tables or "fixes" anything.
//   - A check that throws is UNKNOWN, not an unhandled error and not a guess.
import { prisma, getPrismaPoolStats, getPoolSettings } from "@/lib/prisma";
import { safeErrorTag } from "@/lib/safe-error-log";
import { isProductionEnvironment } from "@/lib/env";
import { trustedProxyConfig } from "@/lib/request-ip";
import { getMigrationStatus } from "@/server/system/migration-status";
import { getCardVaultStatus, CARD_VAULT_MODE_ACCEPTED } from "@/server/security/card-vault-status";
import { getKeyringStatus } from "@/server/security/card-keyring";
import { getDatabaseTlsMode } from "@/lib/db-tls";
import { getCardRetentionDays } from "@/server/security/card-retention-schedule";
import { getGeoIpDatabaseStatus, MAX_DATABASE_AGE_DAYS } from "@/server/geo/ip-geolocation";
import { websiteSignatureRequired } from "@/server/website-request-signature";
import { isLeadIngestSecretConfigured } from "@/server/lead-ingest-context";

export type HealthState = "HEALTHY" | "WARNING" | "CRITICAL" | "UNKNOWN";
export type HealthGroup = "critical" | "warning" | "informational";

/**
 * What KIND of non-healthy condition this is — distinct from `state`, which is
 * only "how bad." Two WARNINGs can mean very different things: "connections
 * are briefly high" (recommended) is not "this deployment uses an
 * application-managed card vault, which stays in PCI DSS scope" (a standing
 * security advisory, true for as long as the vault is enabled — improving it
 * needs a different architecture, not an admin action) — conflating the two
 * as one undifferentiated "Warning" is exactly the misclassification a real
 * production incident showed (a security advisory rendered, and worse once
 * escalated by a since-fixed bug, as an operational CRITICAL outage).
 *   blocking           a core flow (e.g. bookings) is broken right now
 *   recommended         degraded / worth fixing soon, no standing risk
 *   security_advisory   a known, standing security/compliance limitation of a
 *                        deliberate architectural choice — not a malfunction
 *   manual_action        needs an operator to configure something outside the
 *                        code (an env var, a certificate, a host setting)
 *   informational       healthy, or intentionally not in use
 */
export type HealthClassification = "blocking" | "recommended" | "security_advisory" | "manual_action" | "informational";

/** The classification implied by `state` alone, for a check that doesn't need to say more. */
export function classificationForState(state: HealthState): HealthClassification {
  if (state === "CRITICAL") return "blocking";
  if (state === "HEALTHY") return "informational";
  return "recommended"; // WARNING or UNKNOWN
}

export type HealthCheckResult = {
  id: string;
  category: string;
  title: string;
  state: HealthState;
  summary: string;
  /** What an Admin should do, when there is something to do. */
  action?: string;
  /** Short, non-sensitive facts (counts, milliseconds, Configured/Missing). */
  facts?: Array<{ label: string; value: string }>;
  /** Overrides classificationForState(state) when the state alone would mislabel this condition. */
  classification?: HealthClassification;
};

export type ConfigStatus = "Configured" | "Missing" | "Invalid";

/** Presence/validity of a base64 key WITHOUT ever exposing it. */
export function base64KeyStatus(raw: string | undefined, expectedBytes: number | { min: number }): ConfigStatus {
  const value = raw?.trim();
  if (!value) return "Missing";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return "Invalid";
  const length = Buffer.from(value, "base64").length;
  if (typeof expectedBytes === "number" ? length !== expectedBytes : length < expectedBytes.min) return "Invalid";
  return "Configured";
}

function envStatus(name: string): ConfigStatus {
  return process.env[name]?.trim() ? "Configured" : "Missing";
}

/** Group an Admin sees a check under. UNKNOWN is a warning: unverified is not "fine". */
export function groupForState(state: HealthState): HealthGroup {
  if (state === "CRITICAL") return "critical";
  if (state === "HEALTHY") return "informational";
  return "warning";
}

export function overallState(results: readonly Pick<HealthCheckResult, "state">[]): HealthState {
  if (results.some((r) => r.state === "CRITICAL")) return "CRITICAL";
  if (results.some((r) => r.state === "WARNING")) return "WARNING";
  if (results.some((r) => r.state === "UNKNOWN")) return "UNKNOWN";
  return "HEALTHY";
}

/** The wording shown for the database connection's TLS state (never includes a host, certificate or connection string). */
function describeDatabaseTls(mode: ReturnType<typeof getDatabaseTlsMode>): string {
  if (mode === "unverified") return "Encrypted, server identity NOT verified (set DATABASE_SSL_CA)";
  if (mode === "disabled") return "Not encrypted - allowed only for a database on a private Docker/host network (DATABASE_SSL_MODE=disable)";
  return "Encrypted and verified";
}

async function guarded(id: string, category: string, title: string, run: () => Promise<Omit<HealthCheckResult, "id" | "category" | "title">>): Promise<HealthCheckResult> {
  try {
    return { id, category, title, ...(await run()) };
  } catch (err) {
    return { id, category, title, state: "UNKNOWN", summary: `This check could not run (${safeErrorTag(err)}).`, action: "Retry; if it persists, check the database connection." };
  }
}

// ── database ──────────────────────────────────────────────────────────────

async function checkDatabaseConnectivity(): Promise<HealthCheckResult> {
  return guarded("database.connectivity", "database", "Database reachable", async () => {
    const t0 = performance.now();
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch (err) {
      return { state: "CRITICAL", summary: `The database did not answer (${safeErrorTag(err)}).`, action: "Check the database service and DATABASE_URL. See docs/DEPLOYMENT.md (database connections)." };
    }
    const ms = Math.round(performance.now() - t0);
    return {
      state: ms > 2500 ? "WARNING" : "HEALTHY",
      summary: ms > 2500 ? "The database answers, but slowly." : "The database answers normally.",
      facts: [{ label: "Round trip", value: `${ms} ms` }],
      action: ms > 2500 ? "A cold connection can take ~1s; consistently slow answers point to network distance or an overloaded database." : undefined,
    };
  });
}

async function checkMigrations(): Promise<HealthCheckResult> {
  return guarded("database.migrations", "database", "Database schema up to date", async () => {
    const status = await getMigrationStatus();
    if (status.state === "unknown") {
      return { state: "UNKNOWN", summary: "The migration history could not be read.", facts: [{ label: "Expected migrations", value: String(status.expected) }] };
    }
    if (status.state === "pending") {
      return {
        state: "CRITICAL",
        summary: `${status.pending.length} migration(s) this version needs have not been applied. Features that use the new columns will fail.`,
        action: "Run `prisma migrate deploy` (deploy/deploy.sh runs it before the new version starts). See docs/DEPLOYMENT.md.",
        facts: [{ label: "Pending", value: status.pending.slice(0, 5).join(", ") + (status.pending.length > 5 ? ", …" : "") }],
      };
    }
    return { state: "HEALTHY", summary: "Every migration this version expects is applied.", facts: [{ label: "Applied / expected", value: `${status.applied} / ${status.expected}` }] };
  });
}

async function checkConnectionPressure(): Promise<HealthCheckResult> {
  return guarded("database.connections", "database", "Database connection headroom", async () => {
    const pool = getPrismaPoolStats();
    const max = getPoolSettings().max;
    const facts: Array<{ label: string; value: string }> = [{ label: "This instance's pool", value: pool ? `${pool.total} open / ${max} max, ${pool.waiting} waiting` : "not yet used" }];
    let serverUsed: number | null = null;
    let serverMax: number | null = null;
    try {
      const rows = await prisma.$queryRaw<Array<{ used: number; max: number }>>`
        SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int AS used,
               current_setting('max_connections')::int AS max`;
      serverUsed = rows[0]?.used ?? null;
      serverMax = rows[0]?.max ?? null;
    } catch {
      // Managed databases may hide pg_stat_activity — report that honestly.
    }
    if (serverUsed !== null && serverMax !== null) facts.push({ label: "Database connections", value: `${serverUsed} of ${serverMax}` });
    else facts.push({ label: "Database connections", value: "Unavailable (not visible to this role)" });

    const ratio = serverUsed !== null && serverMax ? serverUsed / serverMax : null;
    if (ratio !== null && ratio >= 0.95) return { state: "CRITICAL", summary: "The database is nearly out of connections; new requests will start failing.", facts, action: "Use a connection pooler (e.g. PgBouncer) and/or raise the plan's connection limit. See docs/DEPLOYMENT.md." };
    if ((ratio !== null && ratio >= 0.8) || (pool && pool.waiting > 0)) return { state: "WARNING", summary: "Connection usage is high.", facts, action: "Watch this; a pooler or a larger connection limit is the durable fix. See docs/DEPLOYMENT.md." };
    return { state: "HEALTHY", summary: "Connection usage is comfortable.", facts };
  });
}

// ── configuration ─────────────────────────────────────────────────────────

async function checkAuthConfig(): Promise<HealthCheckResult> {
  return guarded("auth.google", "auth", "Google sign-in configuration", async () => {
    const id = envStatus("GOOGLE_CLIENT_ID");
    const secret = envStatus("GOOGLE_CLIENT_SECRET");
    const base = envStatus("APP_BASE_URL");
    const facts = [
      { label: "GOOGLE_CLIENT_ID", value: id },
      { label: "GOOGLE_CLIENT_SECRET", value: secret },
      { label: "APP_BASE_URL", value: base },
    ];
    if (id === "Missing") return { state: "CRITICAL", summary: "Google sign-in is not configured, so no one can log in.", facts, action: "Set GOOGLE_CLIENT_ID (and the secret) in the environment." };
    if (secret === "Missing") return { state: "WARNING", summary: "Google sign-in works, but Gmail connection (which needs the client secret) will not.", facts, action: "Set GOOGLE_CLIENT_SECRET." };
    return { state: "HEALTHY", summary: "Google sign-in credentials are configured.", facts };
  });
}

async function checkGmail(): Promise<HealthCheckResult> {
  return guarded("email.gmail", "email", "Gmail sending", async () => {
    const key = base64KeyStatus(process.env.GMAIL_TOKEN_ENCRYPTION_KEY, 32);
    const [connected, needsReauth, sent24h, failed24h] = await Promise.all([
      prisma.gmailConnection.count({ where: { status: "CONNECTED" } }),
      prisma.gmailConnection.count({ where: { status: { not: "CONNECTED" } } }),
      prisma.emailLog.count({ where: { status: "SENT", createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } } }),
      prisma.emailLog.count({ where: { status: "FAILED", createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } } }),
    ]);
    const facts = [
      { label: "Token encryption key", value: key },
      { label: "Connected mailboxes", value: String(connected) },
      { label: "Mailboxes needing reconnect", value: String(needsReauth) },
      { label: "Emails sent / failed (24h)", value: `${sent24h} / ${failed24h}` },
    ];
    if (key !== "Configured") return { state: "CRITICAL", summary: `Gmail token encryption key is ${key.toLowerCase()}, so emails cannot be sent.`, facts, action: "Set GMAIL_TOKEN_ENCRYPTION_KEY to a base64-encoded 32-byte key (existing connections must be re-linked if it changes)." };
    if (failed24h >= 5 && failed24h > sent24h) return { state: "CRITICAL", summary: "Most emails in the last 24 hours failed to send.", facts, action: "Open Gmail settings, reconnect the affected mailbox, and check Google's status." };
    if (needsReauth > 0) return { state: "WARNING", summary: `${needsReauth} mailbox(es) must be reconnected before they can send.`, facts, action: "The affected user should reconnect Gmail from their settings." };
    if (failed24h >= 3) return { state: "WARNING", summary: "Several emails failed in the last 24 hours.", facts, action: "Review the recent failures in the email log." };
    if (connected === 0) return { state: "WARNING", summary: "No mailbox is connected, so quotes and notifications cannot be emailed.", facts, action: "Connect Gmail for at least one user." };
    return { state: "HEALTHY", summary: "Gmail sending is configured and working.", facts };
  });
}

/**
 * Automatic sequence sending: is the background sender on THIS server process actually operating? Read from the same state the detailed /api/health reports
 * (server/scheduler-status.ts) - never guessed by the browser. "Running" is reported only when a sweep has really finished recently; a live process alone
 * is not evidence. It describes the instance that serves this page.
 */
export async function checkSequenceScheduler(now = Date.now()): Promise<HealthCheckResult> {
  return guarded("sequences.scheduler", "email", "Automatic sequence sending", async () => {
    const { inProcessPollerDisabled } = await import("@/lib/poller-config");
    const { sequenceSchedulerReport } = await import("@/server/scheduler-status");
    const r = sequenceSchedulerReport(inProcessPollerDisabled(), now);
    const facts = [
      { label: "Background sender enabled", value: r.enabled ? "Yes" : "No (DISABLE_IN_PROCESS_POLLER)" },
      { label: "Automatic sending operational", value: r.operational ? "Yes" : "No" },
      { label: "Last successful run", value: r.lastSuccessAt ? r.lastSuccessAt.toISOString().replace("T", " ").slice(0, 19) + " UTC" : "None yet in this process" },
      ...(r.lastSweep ? [{ label: "Last run (looked at / sent / failed)", value: `${r.lastSweep.processed} / ${r.lastSweep.sent} / ${r.lastSweep.failed}` }] : []),
      ...(r.lastErrorTag ? [{ label: "Last error (category)", value: r.lastErrorTag }, { label: "Consecutive failed runs", value: String(r.consecutiveFailures) }] : []),
    ];
    switch (r.state) {
      case "running":
        return { state: "HEALTHY", summary: "Automatic sequence sending is running: the background sender has completed a run recently.", facts };
      case "disabled":
        return {
          state: "WARNING",
          classification: "manual_action",
          summary: "Automatic sequence sending is switched off on this server (DISABLE_IN_PROCESS_POLLER). Sequence emails go out only if something else calls the sweep.",
          facts,
          action: "Make sure a scheduler calls /api/cron/sequences about once a minute (deploy/run-sequence-sweep.sh), or remove the setting to let the server send by itself.",
        };
      case "stalled":
        return {
          state: "CRITICAL",
          summary: r.lastErrorTag ? "Automatic sequence sending is stalled: the last run failed." : "Automatic sequence sending is stalled: no run has finished for several minutes.",
          facts,
          action: "Check that the database is reachable and read the server log for [sequence-sender]. It recovers by itself on the next successful run; due emails are not lost.",
        };
      default:
        return {
          state: "UNKNOWN",
          summary: "The background sender has not started in this server process (yet), so its state cannot be established.",
          facts,
          action: "Wait about a minute after a restart. If this stays, check the server log: the sender starts with the server unless it runs on a runtime that cannot host it.",
        };
    }
  });
}
/**
 * Reply detection: do the mailboxes that send sequence emails actually have the (read-only, metadata) permission that lets the CRM see a customer's reply, and is the
 * check running? A mailbox without it still sends; its enrollments just are NOT stopped automatically when the customer replies, which is exactly what an Admin needs to
 * know. Reads only; counts and categories, never an address, subject or message.
 */
export async function checkSequenceReplyDetection(now = Date.now()): Promise<HealthCheckResult> {
  return guarded("sequences.replies", "email", "Reply detection (sequences stop when a customer replies)", async () => {
    const { hasReplyDetectionScope } = await import("@/server/auth/gmail-oauth-config");
    const { backgroundJobReport } = await import("@/server/scheduler-status");
    const { inProcessPollerDisabled } = await import("@/lib/poller-config");
    const watched = await prisma.lead.findMany({ where: { enrollments: { some: { status: { in: ["ACTIVE", "FAILED"] } } }, assignedAgentId: { not: null } }, distinct: ["assignedAgentId"], select: { assignedAgentId: true } });
    // Contact-only enrollments are sent from the contact's owner, else from the account that enrolled them (see server/sequence-sender.ts): those mailboxes are watched too.
    const contactOnly = await prisma.sequenceEnrollment.findMany({ where: { leadId: null, status: { in: ["ACTIVE", "FAILED"] } }, distinct: ["contactId"], take: 5000, select: { enrolledById: true, contact: { select: { ownerId: true } } } });
    const senderIds = [...new Set([...watched.map((l) => l.assignedAgentId), ...contactOnly.map((e) => e.contact.ownerId ?? e.enrolledById)].filter((id): id is string => !!id))];
    const connections = senderIds.length ? await prisma.gmailConnection.findMany({ where: { accountId: { in: senderIds }, status: "CONNECTED" }, select: { accountId: true, scopes: true, inboundError: true, inboundCheckedAt: true, updatedAt: true, account: { select: { fullName: true } } } }) : [];
    // A sender whose Gmail is revoked, or was never connected, can neither SEND nor detect a reply: that is a different (and worse) problem from a working mailbox that merely lacks
    // the reply permission, so it is listed by name on its own line and reported first.
    const connectedIds = new Set(connections.map((c) => c.accountId));
    const disconnected = senderIds.length ? await prisma.gmailConnection.findMany({ where: { accountId: { in: senderIds }, status: { not: "CONNECTED" } }, select: { accountId: true, account: { select: { fullName: true } } } }) : [];
    const neverConnectedIds = senderIds.filter((id) => !connectedIds.has(id) && !disconnected.some((d) => d.accountId === id));
    const neverConnected = neverConnectedIds.length ? await prisma.account.findMany({ where: { id: { in: neverConnectedIds } }, select: { fullName: true } }) : [];
    const cannotSendNames = [...new Set([...disconnected.map((d) => d.account.fullName), ...neverConnected.map((a) => a.fullName)])].sort();
    const cannotSendList = cannotSendNames.length === 0 ? "None" : cannotSendNames.length > 10 ? `${cannotSendNames.slice(0, 10).join(", ")} and ${cannotSendNames.length - 10} more` : cannotSendNames.join(", ");
    const missing = connections.filter((c) => !hasReplyDetectionScope(c.scopes));
    const without = missing.length;
    // Who must reconnect (staff names only: this page is for Administrators, and a name is what makes the instruction actionable), and how many connected mailboxes in total lack the
    // permission, including ones that are not sending a sequence yet: they will start without reply detection unless they reconnect first. Read-only; no mailbox is contacted.
    const { GMAIL_METADATA_SCOPE } = await import("@/server/auth/gmail-oauth-config");
    const allWithout = await prisma.gmailConnection.count({ where: { status: "CONNECTED", NOT: { scopes: { has: GMAIL_METADATA_SCOPE } } } });
    const names = [...new Set(missing.map((c) => c.account.fullName))].sort();
    const mustReconnect = names.length === 0 ? "None" : names.length > 10 ? `${names.slice(0, 10).join(", ")} and ${names.length - 10} more` : names.join(", ");
    const failing = connections.filter((c) => hasReplyDetectionScope(c.scopes) && c.inboundError);
    const erroring = connections.filter((c) => c.inboundError).length;
    // AUTH (Google no longer accepts the saved sign-in) and SCOPE (the permission was withdrawn) cannot recover by themselves: the person must reconnect Gmail. Other categories
    // (RATE, UNAVAILABLE...) are temporary. Staff names and the category only.
    const needReconnect = [...new Set(failing.filter((c) => /^(AUTH|SCOPE)/i.test(c.inboundError ?? "")).map((c) => c.account.fullName))].sort();
    // A mailbox that has the permission and reports no error, but whose last SUCCESSFUL check is old, is not being checked even though nothing says why.
    const STALE_MS = 30 * 60_000;
    // ...and so is one that has the permission, has reported nothing, and has NEVER completed a check although it was connected (or reconnected) more than 30 minutes ago.
    const stale = connections.filter((c) => hasReplyDetectionScope(c.scopes) && !c.inboundError && (c.inboundCheckedAt ? now - c.inboundCheckedAt.getTime() > STALE_MS : now - c.updatedAt.getTime() > STALE_MS));
    const lastChecked = connections.map((c) => c.inboundCheckedAt?.getTime() ?? 0).reduce((a, b) => Math.max(a, b), 0);
    const job = backgroundJobReport("replies", inProcessPollerDisabled(), now);
    const facts = [
      { label: "Mailboxes sending active sequences", value: String(senderIds.length) },
      { label: "Mailboxes that can detect replies", value: String(connections.length - without) },
      { label: "Mailboxes without the permission", value: String(without) },
      { label: "Sending mailboxes with no working Gmail connection (cannot send or detect replies)", value: cannotSendList },
      { label: "Who must reconnect Gmail", value: mustReconnect },
      { label: "All connected mailboxes without the permission", value: String(allWithout) },
      { label: "Mailboxes whose last check failed", value: String(erroring) },
      { label: "Failure categories", value: [...new Set(failing.map((c) => String(c.inboundError)))].sort().join(", ") || "None" },
      { label: "Must reconnect (sign-in refused or permission withdrawn)", value: needReconnect.length ? needReconnect.slice(0, 10).join(", ") + (needReconnect.length > 10 ? ` and ${needReconnect.length - 10} more` : "") : "None" },
      { label: "Mailboxes not checked for over 30 minutes", value: String(stale.length) },
      { label: "Last mailbox check", value: lastChecked ? new Date(lastChecked).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "None yet" },
    ];
    if (senderIds.length === 0) return { state: "HEALTHY", summary: "No sequence is running, so there is nothing to watch for replies.", facts };
    if (cannotSendNames.length > 0) {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: `${cannotSendNames.length} person(s) who send sequence emails have no working Gmail connection, so their emails cannot be sent and their replies cannot be detected.`,
        facts,
        action: "Each person listed connects or reconnects Gmail from their account menu and allows both permissions. Until then their sequence steps fail and nothing they sent is watched for replies.",
      };
    }
    if (without > 0) {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: `${without} mailbox(es) that send sequence emails cannot see replies, so those sequences are NOT stopped automatically when a customer answers.`,
        facts,
        action: "Each affected user reconnects Gmail from their account menu and allows 'view email metadata'. Until then, replies must be handled by hand (Unenroll). See docs/DEPLOYMENT.md, Reply detection.",
      };
    }
    if (job.state === "stalled") return { state: "CRITICAL", summary: "Reply detection is stalled: a background check failed or none has finished for several minutes.", facts, action: "Check that the database and Google are reachable and read the server log for [sequence-replies]. It recovers by itself; replies are found on the next successful run." };
    if (needReconnect.length > 0) {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: `${needReconnect.length} mailbox(es) can still send but Google refuses the reply check, so their sequences are NOT stopped automatically when a customer answers.`,
        facts,
        action: "Each person listed reconnects Gmail from their account menu and allows 'view email metadata'. Until then, replies must be handled by hand (Unenroll). This does not recover by itself.",
      };
    }
    if (erroring > 0) return { state: "WARNING", summary: `Reply detection failed for ${erroring} mailbox(es) on its last check.`, facts, action: "Usually temporary (Google busy or unreachable); it retries every minute. If the category does not clear, reconnect Gmail (see Gmail sending above)." };
    if (stale.length > 0) {
      return { state: "WARNING", summary: `${stale.length} mailbox(es) have not completed a reply check for over 30 minutes, with no error recorded.`, facts, action: "Read the server log for [sequence-replies] and confirm the background check is running. Until a check completes, replies from those mailboxes are not being detected." };
    }
    if (job.state === "disabled") return { state: "WARNING", classification: "manual_action", summary: "Reply detection is switched off on this server (DISABLE_IN_PROCESS_POLLER).", facts, action: "Remove DISABLE_IN_PROCESS_POLLER, or have a scheduler call /api/cron/sequence-replies about once a minute." };
    if (job.state === "not_started") return { state: "UNKNOWN", summary: "Reply detection has not run in this server process (yet).", facts, action: "Wait about a minute after a restart." };
    return { state: "HEALTHY", summary: "Replies are being detected: every sending mailbox has the permission and the check is running.", facts };
  });
}

/**
 * Marketing-campaign delivery runs in the same in-process poller as the sequence sweep. Healthy only when it has finished a run recently; Critical when it failed on its last
 * run or has been silent; Warning when the poller is switched off (it simply waits: nothing is lost); Unknown right after a restart.
 * Reported per server process, error CATEGORY only. It reads state; it never starts, runs or schedules anything.
 */
/**
 * Who marketing e-mail can reach. READ-ONLY and counts only (no address): active subscribers by how they arrived. Typed-by-staff addresses are never sent to; older records with no recorded
 * origin are left out unless the business set MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false. Whether sending to older records is lawful is the business's own question, not this page's.
 */
export async function checkMarketingConsent(): Promise<HealthCheckResult> {
  return guarded("marketing.consent", "email", "Marketing consent records", async () => {
    const { excludesUnverifiedSubscribers } = await import("@/lib/subscriber-opt-in");
    const rows = await prisma.subscriber.groupBy({ by: ["consentBasis"], where: { status: "SUBSCRIBED" }, _count: { _all: true } });
    const count = (basis: string) => rows.find((r) => r.consentBasis === basis)?._count._all ?? 0;
    const signedUp = count("CUSTOMER_OPT_IN");
    const attested = count("STAFF_ATTESTED");
    const typed = count("STAFF_ENTERED");
    const legacy = count("LEGACY_UNVERIFIED");
    const excluding = excludesUnverifiedSubscribers();
    const facts = [
      { label: "Active, signed up themselves", value: String(signedUp) },
      { label: "Active, recorded by staff (who, when, wording kept)", value: String(attested) },
      { label: "Active, typed by staff with no agreement recorded (never sent to)", value: String(typed) },
      { label: "Active, older record with no recorded origin", value: `${legacy} (${excluding ? "not sent to" : "STILL sent to"})` },
    ];
    if (legacy > 0 && !excluding) {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: `${legacy} active subscriber(s) with no recorded origin are still being sent marketing e-mail because MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false is set.`,
        facts,
        action: "Confirm with your adviser that sending to them is lawful for your customers, or remove the setting so they wait until an agreement is recorded.",
      };
    }
    if (typed + (excluding ? legacy : 0) > 0) {
      return {
        state: "HEALTHY",
        classification: "informational",
        summary: `${typed + (excluding ? legacy : 0)} active subscriber(s) are not sent marketing e-mail because no agreement is recorded for them. Nobody was unsubscribed.`,
        facts,
        action: "Where you do know a person agreed, add the address again with the 'agreed' box ticked (Subscriptions, or a lead or contact): that records you, the time and the wording.",
      };
    }
    return { state: "HEALTHY", summary: "Every active subscriber has a recorded way of arriving that marketing e-mail may use.", facts };
  });
}

export async function checkMarketingWorkers(now = Date.now()): Promise<HealthCheckResult> {
  return guarded("marketing.workers", "email", "Campaign delivery", async () => {
    const { inProcessPollerDisabled } = await import("@/lib/poller-config");
    const { backgroundJobReport } = await import("@/server/scheduler-status");
    const disabled = inProcessPollerDisabled();
    const reports = [backgroundJobReport("campaigns", disabled, now)];
    const names: Record<string, string> = { campaigns: "Campaign delivery" };
    const when = (d: Date | null) => (d ? d.toISOString().replace("T", " ").slice(0, 19) + " UTC" : "None yet in this process");
    const facts = reports.flatMap((r) => [
      { label: names[r.job] + ": last successful run", value: when(r.lastSuccessAt) },
      ...(r.lastErrorTag ? [{ label: names[r.job] + ": last error (category)", value: r.lastErrorTag }, { label: names[r.job] + ": consecutive failed runs", value: String(r.consecutiveFailures) }] : []),
    ]);
    if (reports.some((r) => r.state === "stalled")) {
      return { state: "CRITICAL", summary: "Campaign delivery is stalled: a background run failed or none has finished for several minutes.", facts, action: "Check that the database is reachable and read the server log for [campaign-sender]. It recovers by itself on the next successful run; queued work is not lost." };
    }
    if (reports.every((r) => r.state === "disabled")) {
      return { state: "WARNING", classification: "manual_action", summary: "Background campaign delivery is switched off on this server (DISABLE_IN_PROCESS_POLLER). Queued campaigns wait until it is on again.", facts, action: "Remove DISABLE_IN_PROCESS_POLLER (and restart) to let this server process them." };
    }
    if (reports.some((r) => r.state === "not_started")) {
      return { state: "UNKNOWN", summary: "The background worker has not started in this server process (yet), so its state cannot be established.", facts, action: "Wait about a minute after a restart. If this stays, check the server log." };
    }
    return { state: "HEALTHY", summary: "Campaign delivery is running: the background job completed a run recently.", facts };
  });
}


async function checkCardVault(): Promise<HealthCheckResult> {
  return guarded("payment.vault", "payment", "Card vault & booking readiness", async () => {
    const vault = getCardVaultStatus();
    const facts: Array<{ label: string; value: string }> = [
      { label: "Application environment", value: vault.environment },
      { label: "Vault state", value: vault.state.replace(/_/g, " ") },
      { label: "Vault explicitly enabled (CARD_VAULT_MODE)", value: vault.productionClass ? (vault.modeAccepted ? "Yes" : "No") : "Not required outside production" },
      { label: "Key ring", value: vault.key === "configured" ? "Valid" : vault.key === "missing" ? "Missing" : "Invalid" },
      { label: "Current key version", value: vault.keyVersion ?? "None" },
      { label: "Keys in ring", value: String(vault.keyIds.length) },
      { label: "Card storage", value: vault.storageAvailable ? "Available" : "Unavailable" },
      { label: "Card security code", value: "Retained encrypted for at most 24 hours after the signed booking form, then destroyed" },
      { label: "Scheduled card retention purge", value: getCardRetentionDays() === null ? "Disabled (CARD_RETENTION_DAYS not set — a business decision)" : `Enabled: cards older than ${getCardRetentionDays()} days are destroyed daily` },
      { label: "Database TLS", value: describeDatabaseTls(getDatabaseTlsMode()) },
    ];
    if (vault.problems.length > 0) facts.push({ label: "Key ring problems", value: vault.problems.join("; ") });

    if (vault.blockedBy === "vault_not_enabled") {
      return {
        state: "CRITICAL",
        classification: "blocking",
        summary: "Customers cannot complete bookings: this is a production-class environment and the card vault has not been explicitly enabled (nothing is charged, no booking is recorded).",
        action: `Enabling the CRM's own application-level card vault is a deliberate decision: set CARD_VAULT_MODE to exactly "${CARD_VAULT_MODE_ACCEPTED}" (and a valid key ring) in the production environment file, then redeploy. A generic setting such as APP_ENV=staging does NOT enable it. The vault uses application-managed keys and is NOT PCI DSS-grade — see docs/CARD_VAULT_SECURITY.md.`,
        facts,
      };
    }
    if (vault.blockedBy === "key_missing" || vault.blockedBy === "key_invalid") {
      return {
        state: vault.productionClass ? "CRITICAL" : "WARNING",
        classification: vault.productionClass ? "blocking" : "manual_action",
        summary: `Customers cannot complete bookings: the card key ring is ${vault.blockedBy === "key_missing" ? "not configured" : "invalid"}, so a card cannot be encrypted for storage.`,
        action: "Set CARD_ENCRYPTION_KEY (or CARD_ENCRYPTION_KEYS + CARD_ENCRYPTION_KEY_ID) to base64-encoded 32-byte keys (openssl rand -base64 32), then redeploy. Cards already stored need their ORIGINAL key — never replace a key that has data under it; add the new key to the ring instead.",
        facts,
      };
    }

    // Ciphertext metadata only (counts by key id) — the encrypted value is never returned.
    const [counts] = await prisma.$queryRaw<Array<{ total: number; purged: number; current: number }>>`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE "encryptedPan" = 'cv2.purged')::int AS purged,
             COUNT(*) FILTER (WHERE "encryptedPan" LIKE 'cv2.%' AND "encryptedPan" <> 'cv2.purged' AND split_part("encryptedPan", '.', 2) = ${vault.keyVersion ?? ""})::int AS current
      FROM "PaymentMethod"
    `;
    const olderKey = Math.max(0, (counts?.total ?? 0) - (counts?.purged ?? 0) - (counts?.current ?? 0));
    facts.push({ label: "Stored cards", value: String((counts?.total ?? 0) - (counts?.purged ?? 0)) }, { label: "Cards on an older key / legacy format", value: String(olderKey) });

    const summary: string[] = [];
    const actions: string[] = [];
    // Most-actionable-first: if more than one condition applies, the check's
    // overall classification is the one requiring the most active attention —
    // never the baseline advisory, and never silent about a required manual step.
    let classification: HealthClassification = "security_advisory";
    if (vault.productionClass) {
      summary.push("Customers can complete bookings using the CRM's application-level card vault on a production deployment. Cards are encrypted with an application-managed key (AES-256-GCM) — this is NOT PCI DSS-grade key management and the deployment remains in PCI DSS scope.");
      actions.push("Keep Reveal limited to explicitly granted staff, protect the key ring, rotate keys per docs/CARD_VAULT_SECURITY.md, and treat the remaining PCI DSS gaps listed there as open risks.");
    }
    if (olderKey > 0) {
      summary.push(`${olderKey} stored card(s) are not encrypted under the current key version.`);
      actions.push("Run the rotation script (npm run cards:rotate, then with --apply) as described in docs/CARD_VAULT_SECURITY.md. Keep every older key in the ring until it reports 0.");
      classification = "recommended";
    }
    if (vault.productionClass && getDatabaseTlsMode() === "unverified") {
      summary.push("The database connection is encrypted but the server's identity is not verified, so a network attacker could impersonate the database.");
      actions.push("Set DATABASE_SSL_CA to your database provider's CA certificate (Aiven: the project CA certificate) and redeploy — see docs/CARD_VAULT_SECURITY.md.");
      classification = "manual_action";
    }
    if (summary.length > 0) return { state: "WARNING", classification, summary: summary.join(" "), action: actions.join(" "), facts };
    return { state: "HEALTHY", classification: "informational", summary: "Card storage is available: the key ring is valid (local/non-production).", facts };
  });
}

async function checkSignerIp(): Promise<HealthCheckResult> {
  return guarded("signer.ip", "security", "Signer IP capture", async () => {
    const cfg = trustedProxyConfig();
    const facts: Array<{ label: string; value: string }> = [
      { label: "Trusted proxy mode", value: cfg.mode === "none" ? "none" : `${cfg.mode} (${cfg.source === "platform" ? "detected from the platform" : "explicit"})` },
    ];
    if (cfg.mode === "none") {
      if (isProductionEnvironment()) {
        return { state: "WARNING", summary: "Signer IP addresses are NOT being recorded: no trusted proxy is configured (or it was explicitly set to none).", facts, action: "Set TRUSTED_PROXY to describe the real proxy in front of the app (cloudflare / nginx / generic). See docs/DEPLOYMENT.md." };
      }
      return { state: "HEALTHY", summary: "Local/development: there is no proxy, so no IP is recorded (expected).", facts };
    }
    const recent = await prisma.signature.findMany({ orderBy: { signedAt: "desc" }, take: 10, select: { ipAddress: true } });
    const missing = recent.filter((s) => !s.ipAddress).length;
    facts.push({ label: "Recent signings without an IP", value: `${missing} of ${recent.length}` });
    if (recent.length >= 5 && missing === recent.length) {
      return { state: "WARNING", summary: "IP capture is enabled but none of the latest signings recorded an address.", facts, action: "Check that the configured proxy really sets the forwarding header (see docs/DEPLOYMENT.md)." };
    }
    return { state: "HEALTHY", summary: "Signer IP capture is enabled.", facts };
  });
}

/**
 * The local IP-geolocation database (docs/GEOIP.md). OPTIONAL: without it every sign-in / submission location is country-level at best (what the edge supplies), which is honest and
 * harmless - so "not installed" is HEALTHY with a plain note (the catalogue's rule for optional features), while a file that EXISTS but is stale or unusable is a WARNING because
 * something that was set up has stopped working. Reports a category, the database product name and its build date - never a path, an address or a record.
 */
export async function checkGeoIpDatabase(): Promise<HealthCheckResult> {
  return guarded("geo.database", "security", "IP geolocation database", async () => {
    const s = await getGeoIpDatabaseStatus();
    const facts: Array<{ label: string; value: string }> = [{ label: "State", value: { ready: "Ready", stale: "Out of date", missing: "Not installed", unusable: "Unusable" }[s.state] }];
    if (s.databaseType) facts.push({ label: "Database", value: s.databaseType });
    if (s.builtAt) facts.push({ label: "Built", value: `${s.builtAt.toISOString().slice(0, 10)} (${s.ageDays} days ago)` });
    if (s.installedAt) facts.push({ label: "Installed here", value: s.installedAt.toISOString().slice(0, 10) });
    if (s.update) {
      facts.push({ label: "Last update attempt", value: `${s.update.lastOutcome === "success" ? "Succeeded" : "Failed"} ${s.update.lastAttemptAt.toISOString().slice(0, 10)}${s.update.lastError ? ` - ${s.update.lastError}` : ""}` });
      facts.push({ label: "Last successful update", value: s.update.lastSuccessAt ? s.update.lastSuccessAt.toISOString().slice(0, 10) : "Never recorded" });
    }
    // The most recent update attempt failed: whatever the database's own state, a person should look (the database that is serving is unchanged by a failed attempt).
    if (s.update?.lastOutcome === "failed" && s.state !== "unusable") {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: `The last attempt to update the IP geolocation database failed${s.update.lastError ? ` (${s.update.lastError})` : ""}. ${s.state === "missing" ? "No database is installed, so locations stay country-level." : `The database in use is unchanged${s.ageDays !== undefined ? ` and is ${s.ageDays} days old` : ""}.`}`,
        facts,
        action: "Run the geoip-update tools service again (docs/GEOIP.md section 2b); `npm run geoip:status` inside it shows the same record.",
      };
    }
    if (s.state === "ready") return { state: "HEALTHY", summary: "City-level approximate locations are available for sign-ins and website submissions (estimated from the IP address, never exact).", facts };
    if (s.state === "stale") {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: `The IP geolocation database is ${s.ageDays} days old (limit ${MAX_DATABASE_AGE_DAYS}). It is still used, but cities and regions may be out of date.`,
        facts,
        action: "Update the file (monthly): docs/GEOIP.md section 2b - run the geoip-update tools service. No restart is needed.",
      };
    }
    if (s.state === "unusable") {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: "An IP geolocation database file is present but cannot be used (unreadable, corrupt or not a City database). Locations fall back to country-level.",
        facts,
        action: "Replace it: docs/GEOIP.md section 2b (npm run geoip:verify names the problem).",
      };
    }
    return {
      state: "HEALTHY",
      classification: "informational",
      summary: "No IP geolocation database is installed (optional): sign-in and submission locations are country-level at best, and shown that way. City and region need the free DB-IP file - see docs/GEOIP.md section 2b.",
      facts,
    };
  });
}

/**
 * How website-to-CRM requests are authenticated (docs/WEBSITE_SIGNING_STRICT_MODE.md). Production always requires a signature, so the questions are whether this
 * server can verify one (a usable secret) and whether its configuration says so explicitly (WEBSITE_SIGNATURE_REQUIRED=true, which deploy.sh insists on).
 */
export async function checkWebsiteSigning(): Promise<HealthCheckResult> {
  return guarded("website.signing", "security", "Website request signing", async () => {
    const configured = isLeadIngestSecretConfigured();
    const required = websiteSignatureRequired();
    const stated = (process.env.WEBSITE_SIGNATURE_REQUIRED ?? "").trim().toLowerCase() === "true";
    const facts = [
      { label: "Shared signing secret", value: configured ? "Configured" : "Missing" },
      { label: "Signature required", value: required ? "Yes" : "No" },
      { label: "WEBSITE_SIGNATURE_REQUIRED=true", value: stated ? "Set" : "Not set" },
    ];
    if (required && !configured) {
      return {
        state: "CRITICAL",
        summary: "Website requests are being refused: signatures are required but LEAD_INGEST_SECRET is missing or shorter than 32 characters, so none can be verified.",
        facts,
        action: "Set LEAD_INGEST_SECRET (at least 32 characters, identical on the website) and recreate the app container (docker compose up -d app) - docs/WEBSITE_SIGNING_STRICT_MODE.md.",
      };
    }
    if (required && !stated && isProductionEnvironment()) {
      return {
        state: "WARNING",
        classification: "manual_action",
        summary: "Signatures are required (production always requires them), but the configuration does not say so: the next deployment will be refused until it does.",
        facts,
        action: "Set WEBSITE_SIGNATURE_REQUIRED=true in .env and recreate the app container (docker compose up -d app) - docs/WEBSITE_SIGNING_STRICT_MODE.md.",
      };
    }
    if (required) return { state: "HEALTHY", summary: "Strict: every website request must carry a valid, single-use signature bound to its method, path, company and body. Unsigned, replayed and modified requests are refused.", facts };
    return { state: "HEALTHY", summary: "Local/development: website requests are not required to be signed.", facts };
  });
}

/** How long an expired rate-limit counter may remain before the daily maintenance is considered not to be running (one missed day plus margin). */
export const MAINTENANCE_OVERDUE_HOURS = 48;

/**
 * Whether the daily housekeeping (GET /api/cron/tasks: deploy/run-daily-maintenance.sh and its systemd timer, which nothing installs by itself) is running.
 * Its trace in the database is that expired rate-limit counters disappear; their keys hold client addresses, so leftovers are also a retention matter. Read only.
 */
export async function checkDailyMaintenance(now = Date.now()): Promise<HealthCheckResult> {
  return guarded("maintenance.daily", "application", "Daily maintenance", async () => {
    const overdue = await prisma.rateLimitCounter.count({ where: { expiresAt: { lt: new Date(now - MAINTENANCE_OVERDUE_HOURS * 3600_000) } } });
    const facts = [{ label: `Rate-limit counters expired more than ${MAINTENANCE_OVERDUE_HOURS} hours ago`, value: String(overdue) }];
    if (overdue === 0) return { state: "HEALTHY", summary: "No overdue housekeeping: expired rate-limit counters are being removed.", facts };
    if (!isProductionEnvironment()) return { state: "HEALTHY", classification: "informational", summary: "Local/development: no daily maintenance is scheduled here.", facts };
    return {
      state: "WARNING",
      classification: "manual_action",
      summary: "The daily maintenance has not run for over two days: expired rate-limit counters (their keys contain client IP addresses) and abandoned document uploads are not being removed.",
      facts,
      action: "Install or repair the timer deploy/systemd/compass-tools-maintenance.timer (docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md 10.3); run it once with: bash deploy/run-daily-maintenance.sh",
    };
  });
}

async function checkEncryptionKeys(): Promise<HealthCheckResult> {
  return guarded("security.keys", "security", "Encryption keys", async () => {
    const ipEnc = base64KeyStatus(process.env.IP_ENCRYPTION_KEY, 32);
    const ipHash = base64KeyStatus(process.env.IP_HASH_KEY, { min: 16 });
    const gmail = base64KeyStatus(process.env.GMAIL_TOKEN_ENCRYPTION_KEY, 32);
    const leadIdentity = base64KeyStatus(process.env.LEAD_IDENTITY_KEY, { min: 32 });
    const cardRing = getKeyringStatus();
    const facts = [
      { label: "IP vault encryption key", value: ipEnc },
      { label: "IP vault search key", value: ipHash },
      { label: "Gmail token key", value: gmail },
      { label: "Lead duplicate-detection key", value: leadIdentity },
      { label: "Card vault key ring", value: cardRing.state === "configured" ? "Configured" : cardRing.state === "missing" ? "Missing" : "Invalid" },
    ];
    if (ipEnc === "Invalid" || ipHash === "Invalid" || gmail === "Invalid" || cardRing.state === "invalid") {
      return { state: "CRITICAL", summary: "An encryption key is set but not a valid key; anything it protects cannot be read or written.", facts, action: "Regenerate it as a base64-encoded 32-byte key and update the environment." };
    }
    if (ipEnc !== "Configured" || ipHash !== "Configured") {
      return { state: "WARNING", summary: "The IP vault keys are not configured, so the encrypted cross-booking IP history is not being written.", facts, action: "Set IP_ENCRYPTION_KEY and IP_HASH_KEY (each a base64-encoded 32-byte key)." };
    }
    if (leadIdentity !== "Configured") {
      return { state: "WARNING", summary: "Possible-duplicate detection for website flight requests is OFF: LEAD_IDENTITY_KEY is " + (leadIdentity === "Missing" ? "not set" : "not a valid key (base64, at least 32 bytes)") + ". Leads are still saved; none is marked as a possible duplicate.", facts, action: "Set LEAD_IDENTITY_KEY (openssl rand -base64 32) and recreate the app container (docker compose up -d app)." };
    }
    return { state: "HEALTHY", summary: "Encryption keys are present and well-formed.", facts };
  });
}

// ── data integrity ────────────────────────────────────────────────────────

async function checkBookingIntegrity(): Promise<HealthCheckResult> {
  return guarded("bookings.integrity", "bookings", "Bookings complete and consistent", async () => {
    const [incomplete, signedNoBooking] = await Promise.all([
      prisma.$queryRaw<Array<{ ref: string }>>`
        SELECT b."bookingReference" AS ref
        FROM "Booking" b
        JOIN "Quote" q ON q."id" = b."quoteId"
        LEFT JOIN "PaymentMethod" pm ON pm."bookingId" = b."id"
        LEFT JOIN "Signature" s ON s."bookingId" = b."id"
        GROUP BY b."id", q."id", s."id"
        HAVING COUNT(pm."id") = 0 OR q."status" IN ('SENT', 'READ', 'VIEWED') OR s."id" IS NULL
        ORDER BY b."createdAt" DESC
        LIMIT 20`,
      prisma.quote.count({ where: { status: "SIGNED", booking: { is: null }, updatedAt: { lt: new Date(Date.now() - 15 * 60_000) } } }),
    ]);
    const facts = [
      { label: "Bookings needing review", value: String(incomplete.length) + (incomplete.length === 20 ? "+" : "") },
      { label: "Signed quotes with no booking", value: String(signedNoBooking) },
    ];
    if (incomplete.length > 0) facts.push({ label: "References", value: incomplete.slice(0, 8).map((r) => r.ref).join(", ") });
    if (incomplete.length === 0 && signedNoBooking === 0) return { state: "HEALTHY", summary: "No half-finished bookings found.", facts };
    return {
      state: "WARNING",
      summary: "Some bookings look incomplete (no saved payment method, no signature, or the quote was never marked signed). Nothing is changed automatically.",
      action: "Review each reference with the customer and repair or remove it by hand. `npm run db:find-incomplete-bookings` prints the same list.",
      facts,
    };
  });
}

async function checkLeadQueue(): Promise<HealthCheckResult> {
  return guarded("leads.queue", "leads", "Lead distribution queue", async () => {
    const stalledBefore = new Date(Date.now() - 30 * 60_000);
    const [stalled, activeWorkers] = await Promise.all([
      prisma.lead.count({ where: { source: "WEBSITE", assignedAgentId: null, queueDistributedAt: null, createdAt: { lt: stalledBefore } } }),
      prisma.leadQueueEntry.count({ where: { isActive: true } }),
    ]);
    const facts = [
      { label: "Website leads waiting > 30 min", value: String(stalled) },
      { label: "Workers accepting leads", value: String(activeWorkers) },
    ];
    if (stalled > 0 && activeWorkers > 0) return { state: "WARNING", summary: "Website leads are waiting for assignment even though workers are available.", facts, action: "Open Leads → Queue to assign them, or check for a stuck distribution pass." };
    if (stalled > 0) return { state: "HEALTHY", summary: "Some website leads are waiting, but no worker has joined the queue (nothing is stuck — no one is available).", facts };
    return { state: "HEALTHY", summary: "No website leads are stuck.", facts };
  });
}

async function checkRecentIncidents(): Promise<HealthCheckResult> {
  return guarded("incidents.open", "incidents", "Recorded incidents", async () => {
    // CHECK_* incidents are just this catalogue recorded over time — counting them here
    // would report every failing check a second time. Only event-driven incidents
    // (recorded where a failure actually happened) are summarised.
    const grouped = await prisma.healthEvent.groupBy({ by: ["severity"], where: { resolvedAt: null, NOT: { type: { startsWith: "CHECK_" } } }, _count: { _all: true } });
    const count = (s: string) => grouped.find((g) => g.severity === s)?._count._all ?? 0;
    const critical = count("CRITICAL");
    const warning = count("WARNING");
    const facts = [
      { label: "Open critical", value: String(critical) },
      { label: "Open warnings", value: String(warning) },
    ];
    if (critical > 0) return { state: "CRITICAL", summary: `${critical} critical incident(s) are open (see Incidents below).`, facts, action: "Review the open incidents and resolve their cause." };
    if (warning > 0) return { state: "WARNING", summary: `${warning} warning incident(s) are open (see Incidents below).`, facts };
    return { state: "HEALTHY", summary: "No open incidents.", facts };
  });
}

/** Runs the whole catalogue. Independent checks run in parallel; each is isolated (a failure is one UNKNOWN row). */
export async function runHealthChecks(): Promise<HealthCheckResult[]> {
  // Database connectivity first: if it fails, the DB-dependent checks report UNKNOWN on their own.
  const results = await Promise.all([
    checkDatabaseConnectivity(),
    checkMigrations(),
    checkConnectionPressure(),
    checkAuthConfig(),
    checkGmail(),
    checkSequenceScheduler(),
    checkMarketingWorkers(),
    checkMarketingConsent(),
    checkSequenceReplyDetection(),
    checkCardVault(),
    checkSignerIp(),
    checkGeoIpDatabase(),
    checkWebsiteSigning(),
    checkDailyMaintenance(),
    checkEncryptionKeys(),
    checkBookingIntegrity(),
    checkLeadQueue(),
    checkRecentIncidents(),
  ]);
  return results;
}
