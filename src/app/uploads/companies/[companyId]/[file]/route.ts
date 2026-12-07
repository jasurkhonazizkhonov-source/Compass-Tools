import { NextResponse, type NextRequest } from "next/server";
import { Readable } from "node:stream";
import { localStorage } from "@/server/storage/local";
import { logoContentType, logoStorageKey } from "@/server/storage/logo-keys";

// A company logo, from the persistent upload directory (see lib/logo-storage.ts).
//
// PUBLIC on purpose, with no session check: the logo appears on the customer's quote and booking pages and in emails, which have no sign-in. The route can only ever
// reach a logo - the two path segments must have a logo's exact shape and are turned into a hashed key, never into a path.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ companyId: string; file: string }> };

const NOT_FOUND = () => new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
const UNAVAILABLE = () => new NextResponse(null, { status: 503, headers: { "Cache-Control": "no-store" } });

function headers(file: string, size: number): Record<string, string> {
  return {
    // The type is chosen from the validated name, and nosniff stops a browser second-guessing it.
    "Content-Type": logoContentType(file),
    "Content-Length": String(size),
    "X-Content-Type-Options": "nosniff",
    // Every upload gets a new timestamped name, so one address always means the same bytes.
    "Cache-Control": "public, max-age=31536000, immutable",
  };
}

export async function GET(_request: NextRequest, context: Context) {
  const { companyId, file } = await context.params;
  const key = logoStorageKey(companyId, file);
  if (!key) return NOT_FOUND();
  try {
    const stored = await localStorage.openRead(key);
    if (!stored) return NOT_FOUND();
    return new NextResponse(Readable.toWeb(stored.stream) as ReadableStream, { status: 200, headers: headers(file, stored.size) });
  } catch {
    return UNAVAILABLE();
  }
}

/** Answered without opening a stream that nobody would read. */
export async function HEAD(_request: NextRequest, context: Context) {
  const { companyId, file } = await context.params;
  const key = logoStorageKey(companyId, file);
  if (!key) return NOT_FOUND();
  try {
    const stored = await localStorage.head(key);
    return stored ? new NextResponse(null, { status: 200, headers: headers(file, stored.size) }) : NOT_FOUND();
  } catch {
    return UNAVAILABLE();
  }
}
