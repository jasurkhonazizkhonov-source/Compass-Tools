import { NextResponse } from "next/server";

// The pieces of HTTP handling the website API routes share (POST /api/v1/website/flight-inquiries and PUT .../{key}): the error shape and the size-capped body read.

/** The largest accepted body. A real request is well under 2 KB; the biggest legal one (20 legs + 5000-character notes) is ~12 KB. */
export const MAX_BODY_BYTES = 32 * 1024;
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._-]{8,200}$/;
export const NO_STORE = { "Cache-Control": "no-store" };

export type ErrorCode =
  | "not_found"
  | "not_configured"
  | "unauthorized"
  | "rate_limited"
  | "unsupported_media_type"
  | "payload_too_large"
  | "idempotency_key_required"
  | "precondition_required"
  | "invalid_json"
  | "validation_failed"
  | "idempotency_key_reused"
  | "version_conflict"
  | "invalid_signature"
  | "unavailable"
  | "internal_error";

export function fail(status: number, code: ErrorCode, message: string, extra: { fields?: { path: string; message: string }[]; headers?: Record<string, string> } = {}) {
  return NextResponse.json(
    { ok: false, error: { code, message, ...(extra.fields ? { fields: extra.fields } : {}) } },
    { status, headers: { ...NO_STORE, ...(extra.headers ?? {}) } }
  );
}

/** Reads the body but never more than `max` bytes, so an oversized or endless request cannot be buffered into memory. */
export async function readLimited(req: Request, max: number): Promise<{ ok: true; text: string } | { ok: false }> {
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return { ok: false };
    }
    chunks.push(value);
  }
  return { ok: true, text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8") };
}
