// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";
import { saveLogoVariants, LOGO_STORAGE_FAILED } from "../logo-storage";
import { logoKeyFromUrl, logoStorageKey } from "@/server/storage/logo-keys";
import { KEY_PATTERN, resetStatusCacheForTests } from "@/server/storage/local";
import { GET, HEAD } from "@/app/uploads/companies/[companyId]/[file]/route";

// Company logos are kept in the persistent upload directory and served from there, so a logo works the moment it is uploaded (no restart) and is still there after
// the application is replaced. Real files in a temporary directory; no database.

const variants = { original: Buffer.from("original-bytes"), email: Buffer.from("email-bytes"), web: Buffer.from("web-bytes"), icon: Buffer.from("icon-bytes") };
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "logos-"));
  vi.stubEnv("UPLOAD_STORAGE_DIR", root);
  vi.stubEnv("UPLOAD_MIN_FREE_MB", "0");
  resetStatusCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === ".tmp" ? [] : e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.relative(root, path.join(dir, e.name)).replace(/\\/g, "/")]));
const ask = (url: string, method = GET) => {
  const [companyId, file] = url.replace("/uploads/companies/", "").split("/");
  return method({} as NextRequest, { params: Promise.resolve({ companyId, file }) });
};

describe("company logo storage", () => {
  it("stores the four variants as ordinary upload objects, which is the shape the upload backup accepts", async () => {
    const urls = await saveLogoVariants("default-company", variants, "jpeg");
    expect(urls.originalUrl).toMatch(/^\/uploads\/companies\/default-company\/original-\d+\.jpg$/);
    expect(urls.webUrl).toMatch(/^\/uploads\/companies\/default-company\/web-\d+\.png$/);
    const files = filesUnder(root).sort();
    expect(files).toHaveLength(4);
    for (const f of files) expect(f).toMatch(KEY_PATTERN);
    expect(files).toEqual(Object.values(urls).map((u) => logoKeyFromUrl(u)!).sort());
    expect(readFileSync(path.join(root, logoKeyFromUrl(urls.webUrl)!)).toString()).toBe("web-bytes");
  });

  it("serves each stored logo immediately, with its type and long caching", async () => {
    const urls = await saveLogoVariants("default-company", variants, "gif");
    const web = await ask(urls.webUrl);
    expect(web.status).toBe(200);
    expect(web.headers.get("content-type")).toBe("image/png");
    expect(web.headers.get("x-content-type-options")).toBe("nosniff");
    expect(web.headers.get("cache-control")).toContain("immutable");
    expect(await web.text()).toBe("web-bytes");
    const original = await ask(urls.originalUrl);
    expect(original.headers.get("content-type")).toBe("image/gif");
    expect(await original.text()).toBe("original-bytes");
    const head = await ask(urls.iconUrl, HEAD);
    expect([head.status, head.headers.get("content-length"), head.body]).toEqual([200, String(variants.icon.length), null]);
  });

  it("answers 404 for a missing logo, another company's name and anything that is not a logo name", async () => {
    const urls = await saveLogoVariants("default-company", variants, "png");
    const file = urls.webUrl.split("/").pop()!;
    for (const [companyId, name] of [
      ["default-company", "web-1111111111111.png"],
      ["another-company", file],
      ["default-company", "../../../etc/passwd"],
      ["..", file],
      ["default-company", "web-1111111111111.svg"],
      ["default-company", `${file}.html`],
      ["default-company", logoKeyFromUrl(urls.webUrl)!],
    ]) {
      for (const method of [GET, HEAD]) {
        const res = await method({} as NextRequest, { params: Promise.resolve({ companyId, file: name }) });
        expect([companyId, name, res.status]).toEqual([companyId, name, 404]);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
    }
  });

  it("a logo key never collides with the shape-checked keys of other names, and other addresses have none", () => {
    expect(logoStorageKey("c1", "web-1700000000000.png")).not.toBe(logoStorageKey("c2", "web-1700000000000.png"));
    for (const other of ["/logo.png", "https://example.test/uploads/companies/c1/web-1700000000000.png", "/uploads/companies/c1", "/uploads/companies/c1/x/web-1700000000000.png", null, undefined, ""]) expect(logoKeyFromUrl(other)).toBeNull();
  });

  it("fails with a message for the Administrator, without a server path, when storage is unavailable", async () => {
    vi.stubEnv("UPLOAD_STORAGE_DIR", "relative/not-allowed");
    resetStatusCacheForTests();
    await expect(saveLogoVariants("default-company", variants, "png")).rejects.toThrow(LOGO_STORAGE_FAILED);
    expect((await ask("/uploads/companies/default-company/web-1700000000000.png")).status).toBe(503);
  });
});
