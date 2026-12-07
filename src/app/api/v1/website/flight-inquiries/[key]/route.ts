import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAccountRateLimit, RATE_LIMITS } from "@/server/security/rate-limit";
import { arrivedViaPublicEdge, authenticateWebsiteApi, publicRouteAllowed, websiteApiCompanyId } from "@/server/security/website-api-auth";
import { websiteFlightInquirySchema } from "@/server/lead-intake";
import { applyWebsiteLeadUpdate } from "@/server/website-lead-update";
import { deriveWebsiteLeadId } from "@/server/website-lead-id";
import { auditWebsiteApi } from "@/server/website-api-audit";
import { guardWebsiteRequest } from "@/server/website-signature-guard";
import { fail, readLimited, IDEMPOTENCY_KEY, MAX_BODY_BYTES, NO_STORE } from "@/server/website-api-http";

// PUT /api/v1/website/flight-inquiries/{key}  —  the website's backend sends a CHANGED version of a request it already sent under {key}. Full contract:
// docs/WEBSITE_LEAD_API.md, "Changing a request". Same private network, credential, budgets, strict body and request signature (which binds this method and
// this path, key included) as the creation call; the rules about what may change live in src/server/website-lead-update.ts.
//
// If-Match carries the SHA-256 (64 lower-case hex digits, quoted) of the exact body bytes of each version of this request the website knows it sent.
// Nothing here ever echoes the key, the request body, a stack trace or a database message. Personal data is never logged.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_VERSIONS = 10;

function knownVersions(header: string | null): string[] | null {
  if (!header) return null;
  const tags = header.split(",").map((t) => t.trim().replace(/^W\//, "").replace(/^"|"$/g, ""));
  return tags.length <= MAX_VERSIONS && tags.every((t) => /^[0-9a-f]{64}$/.test(t)) ? tags : null;
}

export async function PUT(req: Request, context: { params: Promise<{ key: string }> }) {
  try {
    return await handle(req, (await context.params).key);
  } catch {
    console.error("[website-api] unexpected error");
    return fail(500, "internal_error", "The change could not be saved. Retry with the same body.");
  }
}

async function handle(req: Request, key: string) {
  if (arrivedViaPublicEdge(req.headers) && !publicRouteAllowed()) return fail(404, "not_found", "Not found.");

  const auth = authenticateWebsiteApi(req.headers);
  if (auth === "not_configured") return fail(503, "not_configured", "This API is not enabled on this server.");
  if (auth === "unauthorized") {
    const failures = await checkAccountRateLimit("website-api", "auth-failure", RATE_LIMITS.WEBSITE_API_AUTH_FAILURES).catch(() => ({ allowed: true as const }));
    if (!failures.allowed) return fail(429, "rate_limited", "Too many failed attempts. Try again later.", { headers: { "Retry-After": String(failures.retryAfterSeconds) } });
    return fail(401, "unauthorized", "Missing or invalid credentials.", { headers: { "WWW-Authenticate": "Bearer" } });
  }

  const budget = await checkAccountRateLimit("website-api", "lead-create", RATE_LIMITS.WEBSITE_API_REQUESTS);
  if (!budget.allowed) return fail(429, "rate_limited", "Too many requests. Retry after the indicated delay.", { headers: { "Retry-After": String(budget.retryAfterSeconds) } });

  if (!/^application\/json(\s*;.*)?$/i.test(req.headers.get("content-type") ?? "")) return fail(415, "unsupported_media_type", "Content-Type must be application/json.");
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d{1,10}$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) return fail(413, "payload_too_large", `The body must be at most ${MAX_BODY_BYTES} bytes.`);
  if (!IDEMPOTENCY_KEY.test(key)) return fail(404, "not_found", "Not found.");
  const versions = knownVersions(req.headers.get("if-match"));
  if (!versions) return fail(428, "precondition_required", "Send If-Match with the quoted SHA-256 of each version of this request that was sent before.");

  const raw = await readLimited(req, MAX_BODY_BYTES);
  if (!raw.ok) return fail(413, "payload_too_large", `The body must be at most ${MAX_BODY_BYTES} bytes.`);

  const guard = await guardWebsiteRequest({
    req,
    body: Buffer.from(raw.text, "utf8"),
    companyId: websiteApiCompanyId(),
    rateLimit: { endpoint: "WEBSITE_FLIGHT", config: RATE_LIMITS.LEAD_CAPTURE },
  });
  if (!guard.ok) {
    if (guard.status === 429) return fail(429, "rate_limited", "Too many requests from this visitor. Retry after the indicated delay.", { headers: { "Retry-After": String(guard.retryAfterSeconds ?? 60) } });
    return guard.status === 503 ? fail(503, "unavailable", "The service is temporarily unavailable. Retry later.") : fail(401, "invalid_signature", "The request signature is missing or invalid.");
  }

  let json: unknown;
  try {
    json = JSON.parse(raw.text);
  } catch {
    return fail(400, "invalid_json", "The body is not valid JSON.");
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) return fail(400, "invalid_json", "The body must be a JSON object.");
  const parsed = websiteFlightInquirySchema.safeParse(json);
  if (!parsed.success) {
    const fields = parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join(".") || "(body)", message: i.message }));
    return fail(400, "validation_failed", "The request did not pass validation.", { fields });
  }

  const companyId = websiteApiCompanyId();
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } }).catch(() => null);
  if (!company) {
    console.error("[website-api] the configured company does not exist");
    return fail(503, "not_configured", "This API is not enabled on this server.");
  }

  const result = await applyWebsiteLeadUpdate({
    leadId: deriveWebsiteLeadId(key),
    companyId,
    data: parsed.data,
    bodySha256: createHash("sha256").update(raw.text, "utf8").digest("hex"),
    knownVersions: versions,
  });
  if (result.status === "not_found") return fail(404, "not_found", "No request was received under this key.");
  if (result.status === "conflict") {
    await auditWebsiteApi({ action: "WEBSITE_API_LEAD_CONFLICT", leadId: deriveWebsiteLeadId(key), companyId });
    return fail(409, "version_conflict", "This request has changed since the version you know, or cannot be changed. Nothing was written.");
  }
  if (result.status !== "unchanged") await auditWebsiteApi({ action: result.status === "updated" ? "WEBSITE_API_LEAD_UPDATED" : "WEBSITE_API_LEAD_CHANGE_NOTED", leadId: result.leadId, companyId });
  return NextResponse.json({ ok: true, leadId: result.leadId, outcome: result.status, revision: result.revision }, { status: 200, headers: NO_STORE });
}
