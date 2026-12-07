// Where a company logo lives on disk. Kept free of server-only imports so the attachments reconcile script can use it too.
//
// A logo keeps its public address, /uploads/companies/<companyId>/<variant>-<timestamp>.<ext> (that is what the Company row stores), but the bytes are an ordinary
// object in the persistent upload directory (see local.ts): the key is a hash of that address, in the same <2 hex>/<64 hex> shape as a Lead document, so logos survive
// a restart or a new container and are covered by deploy/backup-uploads.sh and restore-uploads.sh without any change to them. Nothing can be read through this
// except a logo: the name must have exactly the shape below, and a hash cannot be steered onto a document's random key.
import { createHash } from "node:crypto";

const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LOGO_FILE = /^(original|email|web|icon)-\d{10,16}\.(png|jpg|gif|webp)$/;
const CONTENT_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

export const LOGO_URL_PREFIX = "/uploads/companies/";

/** The storage key of a logo file, or null when the names are not those of a logo. */
export function logoStorageKey(companyId: string, file: string): string | null {
  if (!COMPANY_ID.test(companyId) || !LOGO_FILE.test(file)) return null;
  const hash = createHash("sha256").update(`company-logo/${companyId}/${file}`).digest("hex");
  return `${hash.slice(0, 2)}/${hash}`;
}

/** The storage key behind a stored logo address, or null for any other address (the bundled fallback, an external URL, nothing). */
export function logoKeyFromUrl(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(LOGO_URL_PREFIX)) return null;
  const [companyId, file, ...rest] = url.slice(LOGO_URL_PREFIX.length).split("/");
  return rest.length === 0 && companyId && file ? logoStorageKey(companyId, file) : null;
}

export function logoContentType(file: string): string {
  return CONTENT_TYPES[file.slice(file.lastIndexOf(".") + 1)] ?? "application/octet-stream";
}
