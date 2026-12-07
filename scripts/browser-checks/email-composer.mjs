// Browser check of the manual email composers: a long message must never push Cancel and Send off the screen; only the message box scrolls.
// It needs a real browser (jsdom has no layout), so it is NOT part of `npm test` and the project gains no dependency. Local, disposable data only.
//
//   npm run build
//   DATABASE_URL=postgresql://...@127.0.0.1:PORT/<name containing e2e>  (migrated and seeded; the check adds and removes its own records)
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core   (any installed copy)
//   [AXE_PLAYWRIGHT=/path/to/node_modules/@axe-core/playwright]   adds an accessibility scan of every composer
//   [FIREFOX_BIN=/path/to/playwright/firefox.exe]
//   [VIEWPORTS="laptop 1366,phone 320"]  limits the window sizes;  [SCREENSHOTS=dir]  saves a picture of each long-message case
//   node scripts/browser-checks/email-composer.mjs chromium|webkit|firefox [port]
//
// It starts `next start` itself with throw-away secrets. No Gmail account is connected, so pressing Send sends nothing: the check expects the refusal.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const engine = process.argv[2] ?? "chromium";
const port = Number(process.argv[3] ?? 3401);
const databaseUrl = process.env.DATABASE_URL ?? "";
const target = new URL(databaseUrl || "postgresql://invalid/invalid");
if (!["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) || !/e2e/.test(target.pathname)) throw new Error("refusing: DATABASE_URL must be a loopback database whose name contains 'e2e'");
if (!process.env.PLAYWRIGHT_CORE) throw new Error("set PLAYWRIGHT_CORE to an installed playwright-core");
const playwright = require(process.env.PLAYWRIGHT_CORE);
const AxeBuilder = process.env.AXE_PLAYWRIGHT ? require(process.env.AXE_PLAYWRIGHT).default : null;
const { Client } = require("pg");

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  if (!ok) console.log(`FAIL  ${name}  ${String(detail).slice(0, 900)}`);
};

// CSS viewport = window size divided by the zoom factor; deviceScaleFactor reproduces the zoom's pixel density. A "1366 x 650" laptop window is the base.
const zoomed = (zoom) => ({ viewport: { width: Math.round(1366 / zoom), height: Math.round(650 / zoom) }, deviceScaleFactor: zoom });
const VIEWPORTS = [
  { name: "desktop 1440x900", viewport: { width: 1440, height: 900 } },
  { name: "laptop 1366x650 (100%)", ...zoomed(1) },
  { name: "small laptop 1280x560", viewport: { width: 1280, height: 560 } },
  { name: "laptop at 75% zoom", ...zoomed(0.75) },
  { name: "laptop at 50% zoom", ...zoomed(0.5) },
  { name: "laptop at 150% zoom", ...zoomed(1.5) },
  { name: "laptop at 200% zoom", ...zoomed(2) },
  { name: "tablet 768x1024", viewport: { width: 768, height: 1024 }, touch: true },
  { name: "phone 375x667", viewport: { width: 375, height: 667 }, touch: true },
  { name: "phone 320x568", viewport: { width: 320, height: 568 }, touch: true },
  { name: "phone sideways 844x390", viewport: { width: 844, height: 390 }, touch: true },
];
// Below this height the fields no longer fit above the smallest message box: they scroll between the title and the buttons.
const COMFORTABLE_HEIGHT = 520;
const MESSAGES = {
  short: "Hello,\nHere are your options.\nBest regards",
  medium: Array.from({ length: 30 }, (_, i) => `Line ${i + 1} about the itinerary.`).join("\n"),
  "very long": Array.from({ length: 900 }, (_, i) => `Paragraph ${i + 1}: the outbound flight, the return flight and the fare conditions, in enough words to wrap on a narrow screen.`).join("\n"),
};

const db = new Client({ connectionString: databaseUrl.replace(/\?.*$/, ""), ssl: process.env.NODE_EXTRA_CA_CERTS ? { ca: readFileSync(process.env.NODE_EXTRA_CA_CERTS) } : undefined });
await db.connect();
const tag = `composer${Date.now()}`;
const admin = (await db.query(`SELECT id, email FROM "Account" WHERE role='ADMIN' AND "companyId"='default-company' ORDER BY "createdAt" LIMIT 1`)).rows[0];
if (!admin) throw new Error("the database needs a seeded Administrator");
const contactId = `c-${tag}`;
const leadId = `l-${tag}`;
const subscriberId = `s-${tag}`;
const inquiryId = `i-${tag}`;
const lastName = `Checkperson${tag.slice(-6)}`;
const longAddress = `a.very.long.mailbox.name.for.layout.checks.${tag}@subdomain.example.test`;
/** The records the check needs; removed again at the end, also after a failure. */
async function seed() {
await db.query(`INSERT INTO "Contact" (id,"firstName","lastName","companyId","ownerId","primaryEmail","updatedAt") VALUES ($1,'Composer',$2,'default-company',$3,$4,now())`, [contactId, lastName, admin.id, `${tag}@example.test`]);
for (const [n, address] of [`${tag}@example.test`, longAddress, `second-${tag}@example.test`].entries()) {
  await db.query(`INSERT INTO "ContactEmail" (id,"contactId",email,type,"isPrimary") VALUES ($1,$2,$3,'PERSONAL',$4)`, [`e${n}-${tag}`, contactId, address, n === 0]);
}
await db.query(`INSERT INTO "Lead" (id,"contactId",status,source,"assignedAgentId","updatedAt") VALUES ($1,$2,'QUOTED','PHONE',$3,now())`, [leadId, contactId, admin.id]);
await db.query(`INSERT INTO "Subscriber" (id,"companyId",email,status,"unsubscribeToken","unsubscribedAt","unsubscribeReason","subscribedAt","updatedAt") VALUES ($1,'default-company',$2,'UNSUBSCRIBED',$4,now(),$3,now(),now())`, [subscriberId, `gone-${tag}@example.test`, "Too many messages. ".repeat(50), randomBytes(24).toString("hex")]);
await db.query(`INSERT INTO "ContactInquiry" (id,"companyId","firstName","lastName",email,subject,message,source,"updatedAt") VALUES ($1,'default-company','Composer',$2,$3,'OTHER','Hello','BUSINESS_FLIGHTS_WEBSITE',now())`, [inquiryId, lastName, `inq-${tag}@example.test`]);
}

const token = randomBytes(32).toString("base64url");
await db.query(`UPDATE "Account" SET "activeSessionId"=$1, "sessionCreatedAt"=now() WHERE id=$2`, [token, admin.id]);

const base = `http://localhost:${port}`;
if (await fetch(`${base}/api/health`).then(() => true, () => false)) throw new Error(`port ${port} is already in use`);
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
  cwd: root,
  env: { ...process.env, NODE_ENV: "production", APP_BASE_URL: "https://crm.e2e.test", CRON_SECRET: randomBytes(24).toString("hex"), LEAD_INGEST_SECRET: randomBytes(32).toString("base64url"), DISABLE_IN_PROCESS_POLLER: "true" },
  stdio: ["ignore", "ignore", "ignore"],
});

const ENTRIES = [
  { name: "Leads list", url: `/leads?q=${lastName}`, open: (page) => page.getByRole("button", { name: `Email Composer ${lastName}` }).first().click() },
  { name: "Lead page", url: `/leads/${leadId}`, open: (page) => page.getByRole("button", { name: `Email Composer ${lastName}` }).first().click() },
  { name: "Contacts list", url: `/contacts?q=${lastName}`, open: (page) => page.getByRole("button", { name: `Email Composer ${lastName}` }).first().click() },
  { name: "Contact page", url: `/contacts/${contactId}`, open: (page) => page.getByRole("button", { name: `Email Composer ${lastName}` }).first().click() },
  { name: "Subscriber reply", url: `/subscriptions?status=unsubscribed&q=gone-${tag}%40example.test`, open: (page) => page.getByRole("button", { name: /^Respond gone-/ }).click() },
  { name: "Website inquiry", url: `/get-in-touch/${inquiryId}`, open: (page) => page.getByRole("button", { name: "Email", exact: true }).click() },
];

/** Where the parts of the open composer are, measured in the page. */
const measure = (page) =>
  page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
    };
    const buttons = [...dialog.querySelectorAll("button")];
    const named = (text) => buttons.find((b) => b.textContent.trim() === text);
    const onTop = (el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    };
    const label = (start) => [...dialog.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(start));
    const area = dialog.querySelector("textarea");
    const fields = dialog.querySelector('[data-slot="composer-fields"]');
    const subject = dialog.querySelector('input[placeholder="Subject"]');
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      dialog: box(dialog),
      dialogScrolls: dialog.scrollHeight > dialog.clientHeight + 1,
      send: { ...box(named("Send")), onTop: onTop(named("Send")) },
      cancel: { ...box(named("Cancel")), onTop: onTop(named("Cancel")) },
      to: box(label("To")),
      subject: box(subject),
      messageLabel: box(label("Message")),
      area: { ...box(area), scrollable: area.scrollHeight > area.clientHeight + 1, scrollTop: area.scrollTop },
      fields: fields ? { ...box(fields), scrolls: fields.scrollHeight > fields.clientHeight + 1 } : null,
      pageScrollY: window.scrollY,
      sideways: [dialog, dialog.querySelector('[data-slot="dialog-title"]')].some((el) => el && el.scrollWidth > el.clientWidth + 1),
    };
  });
const inside = (part, m) => part.top >= -0.5 && part.bottom <= m.vh + 0.5 && part.left >= -0.5 && part.right <= m.vw + 0.5;

async function main() {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false)) break;
    if (i > 120 || server.exitCode !== null) throw new Error("the CRM did not start");
    await sleep(1000);
  }
  const options = engine === "chromium" ? { channel: "chrome" } : engine === "firefox" && process.env.FIREFOX_BIN ? { executablePath: process.env.FIREFOX_BIN } : {};
  const browser = await playwright[engine].launch(options);
  console.log(`${engine} ${browser.version()}`);
  try {
    const only = (process.env.VIEWPORTS ?? "").split(",").filter(Boolean);
    for (const vp of VIEWPORTS.filter((v) => only.length === 0 || only.some((o) => v.name.startsWith(o)))) {
      // Firefox has no device scale / touch emulation through this option set; the CSS viewport (which decides the layout) is what matters.
      const context = await browser.newContext({ viewport: vp.viewport, ...(engine !== "firefox" && vp.deviceScaleFactor ? { deviceScaleFactor: vp.deviceScaleFactor } : {}), ...(engine !== "firefox" && vp.touch ? { hasTouch: true } : {}) });
      await context.addCookies([{ name: "compass_dev_account", value: token, url: base, httpOnly: true }]);
      const page = await context.newPage();
      let passedHere = 0;
      for (const entry of ENTRIES) {
        const where = `${vp.name} | ${entry.name}`;
        try {
          await page.goto(base + entry.url, { waitUntil: "load" });
          await entry.open(page);
          const dialog = page.getByRole("dialog");
          await dialog.waitFor();
          await sleep(250); // the opening animation
          const subject = dialog.getByPlaceholder("Subject");
          const message = dialog.getByPlaceholder("Write your message...");
          await subject.fill("Your itinerary");
          for (const [size, text] of Object.entries(MESSAGES)) {
            await message.fill(text);
            await message.evaluate((el) => (el.scrollTop = 0));
            await page.evaluate(() => document.querySelector('[data-slot="composer-fields"]')?.scrollTo(0, 0));
            const m = await measure(page);
            const label = `${where} | ${size}`;
            if (process.env.SCREENSHOTS && size === "very long") await page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${engine}-${label.replace(/\W+/g, "-")}.png`) });
            const d = JSON.stringify(m);
            check(`${label}: the dialog fits the window`, inside(m.dialog, m) && !m.dialogScrolls, d);
            check(`${label}: Cancel and Send are visible and clickable`, inside(m.send, m) && inside(m.cancel, m) && m.send.onTop && m.cancel.onTop, d);
            check(`${label}: the message box is usable`, m.area.height >= 95, d);
            check(`${label}: nothing is cut off sideways`, !m.sideways, d);
            if (m.vh >= COMFORTABLE_HEIGHT) {
              check(`${label}: To, Subject and the Message label are visible without scrolling`, !m.fields?.scrolls && [m.to, m.subject, m.messageLabel].every((p) => inside(p, m)), d);
              if (size === "very long") check(`${label}: the long message scrolls inside its box`, m.area.scrollable, d);
            }
            if (size === "very long" && m.vh >= COMFORTABLE_HEIGHT) {
              await message.hover();
              await message.evaluate((el) => (el.scrollTop = el.scrollHeight));
              const after = await measure(page);
              check(`${label}: scrolling the message moves nothing else`, after.area.scrollTop > 0 && Math.abs(after.subject.top - m.subject.top) < 1 && Math.abs(after.send.top - m.send.top) < 1 && after.pageScrollY === m.pageScrollY, JSON.stringify(after));
              if (engine === "chromium" && !vp.touch) {
                await message.evaluate((el) => (el.scrollTop = 0));
                await message.hover();
                await page.mouse.wheel(0, 600);
                await sleep(300);
                const wheeled = await measure(page);
                check(`${label}: the mouse wheel scrolls the message`, wheeled.area.scrollTop > 0 && Math.abs(wheeled.subject.top - m.subject.top) < 1, JSON.stringify(wheeled));
              }
            }
          }
          // A subject at its 300-character limit with no place to wrap (the box takes no more) must not widen or displace anything.
          await subject.fill("S".repeat(400));
          check(`${where} | very long subject: the box stops at the limit`, (await subject.inputValue()).length <= 300, (await subject.inputValue()).length);
          const wide = await measure(page);
          check(`${where} | very long subject: dialog, buttons and fields stay in the window`, inside(wide.dialog, wide) && !wide.dialogScrolls && !wide.sideways && inside(wide.send, wide) && inside(wide.cancel, wide) && wide.send.onTop && wide.subject.right <= wide.dialog.right + 0.5, JSON.stringify(wide));
          await subject.fill("Your itinerary");
          // Keyboard: subject -> message -> Cancel -> Send (WebKit moves between buttons with Alt+Tab, as Safari does).
          const tab = engine === "webkit" ? "Alt+Tab" : "Tab";
          await subject.focus();
          const order = [];
          for (let i = 0; i < 3; i++) {
            await page.keyboard.press(tab);
            order.push(await page.evaluate(() => document.activeElement.tagName === "TEXTAREA" ? "message" : document.activeElement.textContent.trim()));
          }
          check(`${where}: the keyboard reaches the message, Cancel and Send in order`, order.join(",") === "message,Cancel,Send", order.join(","));
          if (AxeBuilder && vp.name.startsWith("laptop 1366")) {
            const scan = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
            check(`${where}: no accessibility violations`, scan.violations.length === 0, scan.violations.map((v) => `${v.id} ${v.nodes[0]?.html}`).join(" ; "));
          }
          if (vp.name.startsWith("laptop 1366")) {
            // A refused send: the reason must reach the person, the text must stay, nothing is sent. First an over-long message, then one within the limit with no
            // Gmail account connected.
            for (const [text, reason] of [[MESSAGES["very long"], /the limit is 20,000/], [MESSAGES.medium, /Gmail/]]) {
              await message.fill(text);
              await dialog.getByRole("button", { name: "Send", exact: true }).click();
              const toast = page.locator("[data-sonner-toast]").filter({ hasText: reason }).first();
              const shown = await toast.waitFor({ timeout: 15_000 }).then(() => true, () => false);
              check(`${where}: a refused send says why (${reason.source})`, shown, (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / "));
              check(`${where}: a refused send keeps the dialog and the text (${reason.source})`, (await dialog.isVisible()) && (await message.inputValue()) === text, "text changed");
              await dialog.getByRole("button", { name: "Send", exact: true }).and(page.locator(":enabled")).waitFor({ timeout: 15_000 });
            }
          }
          const cancel = dialog.getByRole("button", { name: "Cancel" });
          await cancel.click();
          await dialog.waitFor({ state: "hidden" });
          check(`${where}: Cancel closes the composer`, true);
          passedHere++;
        } catch (error) {
          check(`${where}: completed`, false, error.message.split("\n").slice(0, 3).join(" | "));
        }
      }
      console.log(`  ${vp.name}: ${passedHere}/${ENTRIES.length} composers exercised`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

try {
  await seed();
  await main();
} finally {
  server.kill();
  const sent = Number((await db.query(`SELECT count(*) n FROM "EmailLog" WHERE "toEmail" LIKE $1 AND status='SENT'`, [`%${tag}%`])).rows[0].n);
  check("nothing was sent", sent === 0, sent);
  await db.query(`DELETE FROM "EmailLog" WHERE "contactId"=$1 OR "contactInquiryId"=$2 OR "toEmail" LIKE $3`, [contactId, inquiryId, `%${tag}%`]);
  await db.query(`DELETE FROM "ContactInquiry" WHERE id=$1`, [inquiryId]);
  await db.query(`DELETE FROM "Subscriber" WHERE id=$1`, [subscriberId]);
  await db.query(`DELETE FROM "Activity" WHERE "contactId"=$1 OR "leadId"=$2`, [contactId, leadId]);
  await db.query(`DELETE FROM "Contact" WHERE id=$1`, [contactId]);
  await db.query(`UPDATE "Account" SET "activeSessionId"=NULL, "sessionCreatedAt"=NULL WHERE id=$1`, [admin.id]);
  await db.end();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
