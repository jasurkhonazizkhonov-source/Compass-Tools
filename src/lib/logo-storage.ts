// Saves processed company logo variants in the persistent upload directory (UPLOAD_STORAGE_DIR, the host folder docker compose mounts into the app).
// They used to be written into public/uploads inside the running application: a production server only serves the files that were in public/ when it started, so a new
// logo answered "not found" until a restart, and the next deployment (a new container) deleted it. They are served by the route
// src/app/uploads/companies/[companyId]/[file]/route.ts from where they are stored now.
import { Readable } from "node:stream";
import { hasRoomFor, storeUpload } from "@/server/storage/local";
import { LOGO_URL_PREFIX, logoStorageKey } from "@/server/storage/logo-keys";

export type LogoVariantUrls = {
  originalUrl: string;
  emailUrl: string;
  webUrl: string;
  iconUrl: string;
};

/** Shown to the Administrator on the Company page, so it says what to look at and never contains a server path. */
export const LOGO_STORAGE_FAILED = "The logo could not be saved because file storage is unavailable or full. Check System Health and try again.";

// The three processed variants are always genuinely re-encoded to PNG by
// processLogo() (sharp's .png() call), so they always get a real .png
// extension. The original buffer is preserved byte-for-byte verbatim
// (fidelity, and so an animated GIF upload isn't silently flattened) — it
// keeps its own real format's extension rather than being mislabeled.
function extensionForFormat(format: string): string {
  if (format === "jpeg" || format === "jpg") return "jpg";
  if (format === "gif") return "gif";
  if (format === "webp") return "webp";
  return "png";
}

/** Writes all four buffers for one company, cache-busted with a fresh
 * timestamp per upload so a re-upload is never served stale from a
 * browser/CDN cache under the old filename. Returns public URL paths
 * (relative to the app's own origin — resolved to absolute via
 * absoluteUrl() by callers that need one, e.g. for emails). Throws if any
 * of them cannot be stored, so the company never points at a missing file. */
export async function saveLogoVariants(
  companyId: string,
  variants: { original: Buffer; email: Buffer; web: Buffer; icon: Buffer },
  originalFormat: string
): Promise<LogoVariantUrls> {
  const stamp = Date.now();
  const files: Array<[string, Buffer]> = [
    [`original-${stamp}.${extensionForFormat(originalFormat)}`, variants.original],
    [`email-${stamp}.png`, variants.email],
    [`web-${stamp}.png`, variants.web],
    [`icon-${stamp}.png`, variants.icon],
  ];

  if (!(await hasRoomFor(files.reduce((total, [, data]) => total + data.length, 0)))) throw new Error(LOGO_STORAGE_FAILED);
  for (const [name, data] of files) {
    const key = logoStorageKey(companyId, name);
    if (!key) throw new Error(LOGO_STORAGE_FAILED);
    const stored = await storeUpload(key, Readable.from([data]), { expectedSize: data.length, acceptHead: () => true });
    if (!stored.ok) throw new Error(LOGO_STORAGE_FAILED);
  }

  const [originalUrl, emailUrl, webUrl, iconUrl] = files.map(([name]) => `${LOGO_URL_PREFIX}${companyId}/${name}`);
  return { originalUrl, emailUrl, webUrl, iconUrl };
}
