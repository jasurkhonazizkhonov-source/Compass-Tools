// Shared tokens and helpers of the outbound e-mail system: colours, the escaping functions, the button, the author-content typography (PREMIUM_STYLE), the plain-text conversion.
// The page every customer-facing e-mail is drawn on (navy header, light band, white signature section, navy footer) is itinerary-design.ts: the flight-itinerary e-mails, the ordinary
// one-to-one e-mail, the sequence e-mail and the marketing e-mail all use it, with the itinerary or the author's message in the middle. The internal staff notifications keep their own page
// (templates.ts' renderEmailCard), which shares the tokens below.
//
// Email HTML is not web HTML: tables for layout, inline styles for anything
// that must survive, explicit widths, web-safe font stacks, a `<style>` block
// only as a progressive enhancement (Gmail, Apple Mail and the mobile apps
// read it; classic Outlook ignores it and keeps the inline layout, which is
// already a complete, working design). No JavaScript, no web fonts, no
// background images. Anything written between the backticks of a template
// literal below — CSS comments included — is literal text in every outbound
// email, so engineering commentary stays up here in the TS comments.

export const EMAIL_TOKENS = {
  // A soft, restrained blue-gray page background — not a plain flat gray and
  // never so dark it competes with the white content card.
  pageBackground: "#eef1f6",
  cardBackground: "#ffffff",
  cardBorder: "#e2e5eb",
  border: "#e5e7eb",
  mutedBackground: "#f9fafb",
  text: "#111827",
  textMuted: "#4b5563",
  textSubtle: "#6b7280",
  textFaint: "#6b7280",
  success: "#15803d",
  successBackground: "#ecfdf5",
  successBorder: "#a7f3d0",
  warning: "#92400e",
  warningBackground: "#fffbeb",
  warningBorder: "#fde68a",
  danger: "#b91c1c",
  dangerBackground: "#fef2f2",
  dangerBorder: "#fecaca",
  radius: "14px",
  fontFamily: "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif",
  // Premium layer
  ink: "#0f1b2d",
  inkMuted: "#9fb0c8",
  champagne: "#c9a96e",
  pageBackgroundDeep: "#e2e8f1",
  hairline: "#e6e9ef",
  bodyText: "#1f2937",
  headingFont: "Georgia,'Times New Roman',Times,serif",
} as const;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** For text placed inside an HTML attribute (alt, title) — also escapes quotes. */
export function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Only http(s)/mailto links may become a button or clickable target taken
 * from author-supplied content; anything else (javascript:, data:, a relative
 * path) is rejected.
 */
export function isSafeHref(href: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(href.trim());
}

function parseHex(hex: string): [number, number, number] | null {
  let h = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/(.)/g, "$1$1");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG contrast ratio between two hex colours (1–21), or null if either is not a hex colour. */
export function contrastRatio(a: string, b: string): number | null {
  const ra = parseHex(a);
  const rb = parseHex(b);
  if (!ra || !rb) return null;
  const [hi, lo] = [luminance(ra), luminance(rb)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * A brand colour that is safe to use as a button background: the company's
 * own colour when it is a valid hex, otherwise the neutral ink. The label
 * colour is white or ink — whichever contrasts better with that background.
 */
export function buttonColors(brandColor: string): { background: string; text: string } {
  const background = parseHex(brandColor) ? brandColor : EMAIL_TOKENS.ink;
  const onWhite = contrastRatio(background, "#ffffff") ?? 0;
  const onInk = contrastRatio(background, EMAIL_TOKENS.ink) ?? 0;
  return { background, text: onWhite >= onInk ? "#ffffff" : EMAIL_TOKENS.ink };
}

/**
 * A bulletproof button: the padding and background live on the table cell
 * (classic Outlook ignores padding on an inline anchor), the anchor carries
 * the label. `tone: "secondary"` is an outlined variant for a second action.
 */
export function renderButton(params: { href: string; label: string; brandColor: string; tone?: "primary" | "secondary"; align?: "left" | "center" }): string {
  const { href, label, brandColor, tone = "primary", align = "left" } = params;
  const { background, text } = buttonColors(brandColor);
  const cell =
    tone === "primary"
      ? `background:${background}; border-radius:8px;`
      : `background:#ffffff; border:1px solid ${background}; border-radius:8px;`;
  const labelColor = tone === "primary" ? text : background;
  // A left-aligned table must carry no align attribute: align="left" floats it and the next paragraph wraps beside the button.
  const alignAttr = align === "center" ? " align=\"center\"" : "";
  return `<table role="presentation" class="ct-btn-table" cellpadding="0" cellspacing="0"${alignAttr} style="margin:8px 0 22px;">
    <tr>
      <td class="ct-btn-cell" style="${cell} text-align:center;">
        <a class="ct-btn-link" href="${escapeAttr(href)}" style="display:inline-block; padding:14px 30px; font-family:${EMAIL_TOKENS.fontFamily}; font-size:15px; font-weight:600; line-height:20px; color:${labelColor}; text-decoration:none; border-radius:8px;">${escapeHtml(label)}</a>
      </td>
    </tr>
  </table>`;
}

const LONE_LINK_PARAGRAPH = /<p(?:\s[^>]*)?>\s*<a\s([^>]*)>([^<]{2,40})<\/a>\s*<\/p>/gi;

/**
 * In a marketing campaign, a paragraph that holds nothing but one short link
 * ("Explore the route") is the author's call to action — render it as a
 * button. A bare URL as the link text, a link inside running prose, and any
 * non-http(s)/mailto target stay ordinary links. The author's words and the
 * link target are never altered.
 */
export function promoteLoneLinksToButtons(html: string, brandColor: string): string {
  return html.replace(LONE_LINK_PARAGRAPH, (whole, attrs: string, text: string) => {
    const href = /href\s*=\s*"([^"]+)"/i.exec(attrs)?.[1];
    const label = text.trim();
    if (!href || !isSafeHref(href) || /^(https?:\/\/|www\.)/i.test(label) || label.includes("@")) return whole;
    return renderButton({ href: href.replace(/&amp;/g, "&"), label: label.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"), brandColor });
  });
}

/** A short plain-text summary for the inbox preview line (the hidden preheader). */
export function summarizeForPreheader(html: string, max = 140): string {
  const text = html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Visually hidden inbox-preview text (a long run of invisible characters stops the client pulling body text after it). */
export function renderPreheader(text: string): string {
  const filler = "&#847; ".repeat(60);
  return `<div style="display:none; max-height:0; max-width:0; overflow:hidden; opacity:0; font-size:1px; line-height:1px; color:${EMAIL_TOKENS.pageBackground};">${escapeHtml(text)}${filler}</div>`;
}

/**
 * Typography for author-supplied rich text (the Marketing editor's HTML) and
 * the responsive rules for the premium shell. Class selectors in a head
 * `<style>`: the clients that ignore them fall back to their own readable
 * defaults inside the already-bounded container.
 */
export const PREMIUM_STYLE = `<style>
  img { max-width: 100%; height: auto; }
  .ct-prose { font-family: ${EMAIL_TOKENS.fontFamily}; font-size: 16px; line-height: 1.7; color: ${EMAIL_TOKENS.bodyText}; word-wrap: break-word; overflow-wrap: anywhere; }
  .ct-prose p { margin: 0 0 18px; }
  .ct-prose h1, .ct-prose h2, .ct-prose h3 { font-family: ${EMAIL_TOKENS.headingFont}; font-weight: 700; color: ${EMAIL_TOKENS.ink}; line-height: 1.3; margin: 28px 0 12px; }
  .ct-prose h1 { font-size: 26px; }
  .ct-prose h2 { font-size: 21px; }
  .ct-prose h3 { font-size: 18px; }
  .ct-prose ul, .ct-prose ol { margin: 0 0 18px; padding-left: 22px; }
  .ct-prose li { margin: 0 0 6px; }
  .ct-prose blockquote { margin: 0 0 18px; padding: 4px 0 4px 16px; border-left: 3px solid ${EMAIL_TOKENS.champagne}; color: ${EMAIL_TOKENS.textMuted}; }
  .ct-prose hr { border: 0; border-top: 1px solid ${EMAIL_TOKENS.hairline}; margin: 26px 0; }
  .ct-prose img { border: 0; border-radius: 8px; }
  .ct-prose table { max-width: 100%; }
  .ct-prose > :first-child { margin-top: 0; }
  @media only screen and (max-width: 480px) {
    .ct-pad { padding-left: 22px !important; padding-right: 22px !important; }
    .ct-hero-title { font-size: 25px !important; line-height: 1.3 !important; }
    .ct-prose { font-size: 16px !important; }
    .ct-btn-table { width: 100% !important; }
    .ct-btn-cell { display: block !important; width: 100% !important; box-sizing: border-box; }
    .ct-btn-link { display: block !important; text-align: center !important; padding-left: 12px !important; padding-right: 12px !important; }
  }
</style>`;

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", rarr: "→", larr: "←", mdash: "—", ndash: "–", hellip: "…", bull: "•", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»" };

/**
 * A readable plain-text alternative for an HTML e-mail, used when the caller did not supply one. A message with only an HTML part is treated more suspiciously by mail filters
 * and cannot be read at all by a text-only client or some assistive set-ups; every customer message therefore carries a text part. What it keeps: the words, one line per
 * row, and every real link as "label (address)" (a customer on a text-only client can still open View Deal). What it drops: styles, scripts, the hidden preview line, images
 * (a tracking pixel has no text) and every tag. Only http(s), mailto and tel addresses are written out; anything else (javascript:, data:) is dropped. It reads only the HTML it is
 * given and adds nothing of its own, so it can never expose a field the HTML does not already show.
 */
export function htmlToPlainText(html: string): string {
  let s = html.replace(/\r\n?/g, "\n");
  s = s.replace(/<(script|style|head|title|noscript)\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  // hidden blocks: the inbox preview line is display:none text that must not appear in the body
  s = s.replace(/<([a-z0-9]+)\b[^>]*style\s*=\s*"[^"]*(?:display\s*:\s*none|max-height\s*:\s*0)[^"]*"[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<img\b[^>]*>/gi, "");
  // Line breaks and indentation in the HTML source are only spacing (a browser shows them as one space); real line breaks come from <br> and the closing tags below.
  s = s.replace(/\s+/g, " ");
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, attrs: string, inner: string) => {
    const href = /\bhref\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]?.trim() ?? "";
    const label = inner.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    const safe = /^(https?:\/\/|mailto:|tel:)/i.test(href) ? href : "";
    if (!safe) return label;
    const shown = safe.replace(/^(mailto:|tel:)/i, "");
    if (!label || label === shown || label === safe) return shown;
    return /^(mailto:|tel:)/i.test(safe) ? label : `${label} (${safe})`;
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  // A paragraph-level end (p, headings, lists, quotes) is a blank line; the end of a table, row or plain block is only a line break, so the small fields of a flight card stay together
  // ("Depart / Sat, May 1 / 6:35 PM / New York") instead of being spread over a blank line each. Private-use characters stand in until the tags are gone.
  s = s.replace(/<\/(p|h[1-6]|ul|ol|blockquote)\s*>/gi, "\uE001");
  s = s.replace(/<\/(div|tr|table|section)\s*>/gi, "\uE000");
  s = s.replace(/<\/(td|th)\s*>/gi, "  ");
  s = s.replace(/<[^>]*>/g, "");
  s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? m;
  });
  s = s.replace(/ *[\uE000\uE001]+ */g, (run) => (run.includes("\uE001") ? "\n\n" : "\n"));
  const lines = s.split("\n").map((line) => line.replace(/[ \t ]+/g, " ").trim());
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
