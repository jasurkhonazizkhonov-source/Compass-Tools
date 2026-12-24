// The visual design of every customer-facing e-mail (the ones that carry a flight itinerary, and the ordinary one-to-one, sequence and marketing messages), taken from the approved "Modern Corporate Premium" screenshot (Concept 2): a navy header with the logo in white, a light
// blue-grey content band, white information boxes with fine borders, a navy bar above every leg, white flight cards with a blue accent line, large airport codes, dashed connection strips,
// a separate white signature section and a navy footer.
//
// This module owns the LOOK only. templates.ts decides what is shown (greeting, wording, prices, the resolved signature text) and passes it in; nothing here invents a field or changes wording.
// One itinerary component (renderItineraryBlocks) is shared by every e-mail that shows a flight itinerary: the customer quote / exchange / cancellation / booking-confirmation e-mails
// (which also use the full page, renderCorporateEmail) and the internal staff notifications (which keep their own internal page and use only the itinerary component).
//
// Email HTML is not web HTML: tables for layout, inline styles for anything that must survive, explicit widths, web-safe fonts, a head <style> only as a progressive enhancement (the inline layout
// is already a complete, working design in clients that ignore it). No JavaScript, no web fonts, no background images. Anything inside a template literal below is literal text in every outbound
// e-mail, so engineering commentary stays up here.
import type { ResolvedCompanyBranding } from "@/lib/company-config";
import { companyAddress, companyPrivacyPolicyUrl, companyTermsUrl } from "@/lib/privacy-policy";
import { formatAirportDate, formatAirportTime } from "@/lib/airport-datetime";
import { CURRENCY_SYMBOLS } from "@/lib/currency";
import { calculateJourneyDuration } from "@/lib/flight-duration";
import { EMAIL_TOKENS, escapeAttr, escapeHtml, renderPreheader } from "@/server/email/design-system";
import type { EmailPricing, EmailSegment } from "@/server/email/templates";

/** The approved palette. Plain hex values: e-mail clients cannot read CSS variables. */
export const CORPORATE = {
  page: "#e6ebf3",
  band: "#f3f6fb",
  panel: "#ffffff",
  navy: "#0f2a4a",
  body: "#33475f",
  muted: "#4f6075",
  faint: "#5d6d82",
  line: "#d9e0ea",
  accent: "#2f5fa8",
  chipBg: "#eaf0f9",
  chipFg: "#1f4a8a",
  chipBorder: "#c9d8ee",
  onNavyMuted: "#9fb8dc",
  onNavyLight: "#d4e2f6",
  onNavyBar: "#bcd0ea",
  font: EMAIL_TOKENS.fontFamily,
} as const;
const C = CORPORATE;

/** Logo sizes shown in the approved design: the header logo, and the (smaller) one in the signature. Both keep the proportions of the company logo (object-fit:contain, never stretched). */
export const CORPORATE_LOGO = {
  header: { width: 128, height: 54 },
  signature: { width: 92, height: 39 },
  /** The small mark above the staff-only notifications. */
  compact: { width: 82, height: 35 },
} as const;

export type JourneyBannerState = "scheduled" | "cancelled";

export function formatMinutes(minutes: number | null): string {
  if (minutes == null || minutes < 0) return "";
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function money(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The four cabin names inside an already-escaped cabin label, made bold. Only the word itself: same size, font and colour, the text is never changed. */
function emphasizeCabinWords(escapedCabin: string): string {
  return escapedCabin.replace(/\b(premium[ _]economy|economy|business|first)\b/gi, '<strong style="font-weight:700;">$1</strong>');
}

const WRAP = "word-break:break-word; overflow-wrap:anywhere;";

// ───────────────────────────── small building blocks ─────────────────────────────

/** A small spaced-capitals label in the blue accent. */
export function cKicker(text: string, extraStyle = ""): string {
  return `<div style="margin:0; font-family:${C.font}; font-size:12px; line-height:17px; font-weight:700; letter-spacing:0.14em; text-transform:uppercase; color:${C.accent}; ${extraStyle}">${text}</div>`;
}

export function cGreeting(greetingName: string): string {
  return `<p style="margin:0 0 10px; font-family:${C.font}; font-size:21px; line-height:27px; font-weight:700; color:${C.navy};" class="ct-greeting">${greetingName},</p>`;
}

export function cParagraph(innerHtml: string, extraStyle = ""): string {
  return `<p style="margin:0 0 18px; font-family:${C.font}; font-size:14.5px; line-height:23px; color:${C.body}; ${extraStyle}">${innerHtml}</p>`;
}

/** A white box with a fine border and rounded corners: the unit every group of information is presented in. */
export function cBox(innerHtml: string, opts: { borderColor?: string; background?: string; pad?: string; marginBottom?: string } = {}): string {
  const { borderColor = C.line, background = C.panel, pad = "16px 20px", marginBottom = "16px" } = opts;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${background}" style="background:${background}; border:1px solid ${borderColor}; border-radius:6px; margin:0 0 ${marginBottom};">
    <tr><td style="padding:${pad}; font-family:${C.font};">${innerHtml}</td></tr>
  </table>`;
}

/** The Trip Summary box: route on the left, trip type and passenger count on the right. */
export function cTripSummary(routeHtml: string, detail: string): string {
  return cBox(
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td class="ct-stack" valign="bottom" style="font-family:${C.font};">${cKicker("Trip Summary")}<div style="margin:4px 0 0; font-size:16px; line-height:24px; font-weight:700; color:${C.navy}; ${WRAP}">${routeHtml}</div></td>
      <td class="ct-stack ct-stack-left" valign="bottom" align="right" style="padding-left:12px; font-family:${C.font}; font-size:13.5px; line-height:20px; color:${C.muted};">${detail}</td>
    </tr></table>`,
    { pad: "16px 20px" }
  );
}

/** The status pill at the top of a cancellation / confirmation e-mail. */
export function cBadge(text: string, color: string, background: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr><td bgcolor="${background}" style="background:${background}; border-radius:4px; padding:5px 12px;"><span style="font-family:${C.font}; font-size:11px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:${color};">${text}</span></td></tr></table>`;
}

/** A navy call-to-action button ("View Deal", "Review & Confirm Cancellation"), centred. */
export function cButton(url: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:22px auto 6px;">
    <tr>
      <td bgcolor="${C.navy}" style="background:${C.navy}; border-radius:3px;">
        <a href="${escapeAttr(url)}" style="display:inline-block; padding:13px 30px; font-family:${C.font}; font-size:15px; font-weight:600; line-height:20px; letter-spacing:0.02em; color:#ffffff; text-decoration:none; border-radius:3px;">${label}</a>
      </td>
    </tr>
  </table>`;
}

/** The headline of a marketing e-mail: its subject, on the light band (the `ct-hero-title` class carries the smaller size on a phone). */
export function cHeadline(textHtml: string): string {
  return `<h1 class="ct-hero-title" style="margin:0 0 14px; font-family:${C.font}; font-size:23px; line-height:29px; font-weight:700; color:${C.navy}; word-wrap:break-word; overflow-wrap:anywhere;">${textHtml}</h1>`;
}

/** The unsubscribe notice of a sequence or marketing e-mail, set in the navy footer: light text, the link underlined, the wording supplied by the caller. */
export function cFooterNotice(innerHtml: string): string {
  return `<p style="margin:12px 0 0; font-size:11.5px; line-height:17px; color:${C.onNavyMuted};">${innerHtml}</p>`;
}

/** A link inside the footer notice. */
export function cFooterLink(href: string, labelHtml: string): string {
  return `<a href="${escapeAttr(href)}" style="color:${C.onNavyMuted}; text-decoration:underline;">${labelHtml}</a>`;
}

/** A small centred note under a button. */
export function cNote(innerHtml: string): string {
  return `<p style="margin:12px 0 0; font-family:${C.font}; font-size:12.5px; line-height:19px; color:${C.faint}; text-align:center;">${innerHtml}</p>`;
}

/** The heading above a section that has no box of its own (the itinerary). */
export function cSectionLabel(text: string): string {
  return `<div style="margin:0 0 10px;">${cKicker(text, "font-size:13px; line-height:18px;")}</div>`;
}

function airlineLogo(seg: EmailSegment, airlineCode: string): string {
  return seg.airlineLogoUrl
    ? `<img src="${escapeAttr(seg.airlineLogoUrl)}" width="28" height="28" alt="${escapeAttr(seg.airlineName)}" style="display:block; width:28px; height:28px; border-radius:4px; border:1px solid ${C.line};" />`
    : `<div style="width:28px; height:28px; border-radius:4px; background:${C.chipBg}; text-align:center; line-height:28px; font-size:11px; font-weight:700; color:${C.chipFg};">${airlineCode}</div>`;
}

function cancellationBanner(state: JourneyBannerState): string {
  const [title, text] =
    state === "scheduled"
      ? ["&#9888; Scheduled for Cancellation", "This flight segment is scheduled to be cancelled, pending your confirmation. It has not been cancelled yet."]
      : ["&#9888; Cancellation Confirmed", "This flight segment has been cancelled and is no longer part of your active itinerary."];
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;"><tr>
      <td bgcolor="${EMAIL_TOKENS.dangerBackground}" style="padding:10px 14px; background:${EMAIL_TOKENS.dangerBackground}; border:1px solid ${EMAIL_TOKENS.dangerBorder}; border-radius:4px; font-family:${C.font};">
        <p style="margin:0; font-size:11px; font-weight:700; letter-spacing:0.06em; color:${EMAIL_TOKENS.danger}; text-transform:uppercase;">${title}</p>
        <p style="margin:2px 0 0; font-size:12px; line-height:18px; color:#7f1d1d;">${text}</p>
      </td></tr></table>`;
}

function bonusBanner(): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;"><tr>
      <td bgcolor="${EMAIL_TOKENS.successBackground}" style="padding:10px 14px; background:${EMAIL_TOKENS.successBackground}; border:1px solid ${EMAIL_TOKENS.successBorder}; border-radius:4px; font-family:${C.font};">
        <p style="margin:0; font-size:11px; font-weight:700; letter-spacing:0.06em; color:${EMAIL_TOKENS.success}; text-transform:uppercase;">Bonus Flight — Included at no additional charge</p>
        <p style="margin:2px 0 0; font-size:12px; line-height:18px; color:${C.muted};">This bonus flight is part of your package at no extra cost. It does not replace or change your main flight itinerary.</p>
      </td></tr></table>`;
}

// ───────────────────────────── the itinerary component ─────────────────────────────

/** One flight segment: the airline line and cabin chip, then departure / flight duration / arrival with the large airport codes, inside a card with a blue accent line. */
function segmentBlock(seg: EmailSegment, state: JourneyBannerState | false, boldCabin: boolean): string {
  const isCancelled = !!state;
  // Airline, aircraft, operating-carrier, airport and city names can trace back to raw pasted GDS text: untrusted, escaped before they go into the HTML.
  const airlineName = escapeHtml(seg.airlineName);
  const airlineCode = escapeHtml(seg.airlineCode);
  const aircraft = seg.aircraft ? escapeHtml(seg.aircraft) : null;
  const operatingCarrierLabel = seg.operatingCarrierLabel ? escapeHtml(seg.operatingCarrierLabel) : null;
  const cabin = boldCabin ? emphasizeCabinWords(escapeHtml(seg.cabin)) : escapeHtml(seg.cabin);
  const sameDay = formatAirportDate(seg.departureAt) === formatAirportDate(seg.arrivalAt);
  const bar = isCancelled ? EMAIL_TOKENS.danger : C.accent;
  const banner = state ? cancellationBanner(state) : seg.isExtraLeg ? bonusBanner() : "";

  const place = (align: "left" | "right", code: string, city: string, airportName: string | null | undefined, date: string, time: string) => `
      <div class="ct-code" style="font-size:24px; line-height:28px; font-weight:700; letter-spacing:0.02em; color:${C.navy};">${escapeHtml(code)}</div>
      <div style="font-size:13px; line-height:19px; font-weight:600; color:${C.navy}; ${WRAP}">${escapeHtml(city)}</div>
      ${airportName ? `<div style="font-size:12px; line-height:17px; color:${C.faint}; ${WRAP}">${escapeHtml(airportName)}</div>` : ""}
      <div class="ct-date" style="margin-top:6px; font-size:13px; line-height:19px; color:${C.muted}; text-align:${align};">${date}</div>
      <div class="ct-time" style="font-size:16px; line-height:22px; font-weight:700; color:${C.navy}; white-space:nowrap; text-align:${align};">${time}</div>`;

  return `
  ${banner}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0; ${isCancelled ? "opacity:0.8;" : ""}">
    <tr><td style="border-left:3px solid ${bar}; padding:2px 0 2px 16px; font-family:${C.font};">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td valign="middle" style="padding:0 0 10px;">
            <table role="presentation" cellpadding="0" cellspacing="0"><tr>
              <td width="36" valign="top">${airlineLogo(seg, airlineCode)}</td>
              <td valign="middle" style="font-size:14px; line-height:20px; color:${C.navy}; ${WRAP}"><strong style="font-weight:600;">${airlineName}</strong> <span style="color:${C.muted};">${airlineCode} ${escapeHtml(seg.flightNumber)}</span></td>
            </tr></table>
          </td>
          <td valign="middle" align="right" style="padding:0 0 10px 8px;"><span style="display:inline-block; background:${C.chipBg}; color:${C.chipFg}; border:1px solid ${C.chipBorder}; border-radius:3px; padding:2px 8px; font-size:11px; line-height:15px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase;">${cabin}</span></td>
        </tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr class="ct-seg-row">
          <td width="34%" class="ct-seg-cell" valign="top" style="font-family:${C.font};">${place("left", seg.departureAirportCode, seg.departureCity, seg.departureAirportName, formatAirportDate(seg.departureAt), formatAirportTime(seg.departureAt))}</td>
          <td width="32%" class="ct-seg-cell-mid" valign="middle" align="center" style="padding:0 8px; font-family:${C.font};">
            <div class="ct-dur-label" style="font-size:11px; line-height:15px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:${C.accent};">Flight duration</div>
            <div class="ct-dur-value" style="font-size:14px; line-height:22px; font-weight:600; color:${C.navy}; white-space:nowrap;">${formatMinutes(seg.durationMinutes)}</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="border-top:2px solid ${isCancelled ? EMAIL_TOKENS.danger : C.accent}; font-size:0; line-height:0;">&nbsp;</td></tr></table>
            ${aircraft ? `<div style="margin-top:4px; font-size:12px; line-height:17px; color:${C.muted}; ${WRAP}">${aircraft}</div>` : ""}
            ${operatingCarrierLabel ? `<div style="font-size:12px; line-height:17px; color:${C.muted}; ${WRAP}">${operatingCarrierLabel}</div>` : ""}
          </td>
          <td width="34%" class="ct-seg-cell ct-seg-cell-right" valign="top" align="right" style="text-align:right; font-family:${C.font};">${place("right", seg.arrivalAirportCode, seg.arrivalCity, seg.arrivalAirportName, `${formatAirportDate(seg.arrivalAt)}${!sameDay ? ` <span style="font-weight:700; color:${C.accent}; white-space:nowrap;">(+1 day)</span>` : ""}`, formatAirportTime(seg.arrivalAt))}</td>
        </tr>
      </table>
    </td></tr>
  </table>`;
}

function connectionStrip(city: string, minutes: number): string {
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;">
    <tr><td bgcolor="${C.band}" align="center" style="background:${C.band}; border-top:1px dashed ${C.line}; border-bottom:1px dashed ${C.line}; padding:9px 12px; font-family:${C.font}; font-size:12.5px; line-height:18px; color:${C.muted}; ${WRAP}">&#8618; <strong style="font-weight:600; color:${C.navy};">Connection</strong> — ${formatMinutes(minutes)} layover in <strong style="font-weight:600; color:${C.navy};">${escapeHtml(city)}</strong></td></tr>
  </table>`;
}

/** The navy bar above a leg: its label on the left, its total journey time and connections on the right (one timezone-aware calculation, calculateJourneyDuration). */
function legBar(group: EmailSegment[], label: string): string {
  const journey = calculateJourneyDuration(
    group.map((seg) => ({ departureAt: seg.departureAt, arrivalAt: seg.arrivalAt, departureTimezone: seg.departureTimezone, arrivalTimezone: seg.arrivalTimezone, durationMinutes: seg.durationMinutes }))
  );
  const connectionCities = group.slice(0, -1).map((seg) => escapeHtml(seg.arrivalCity));
  const connectionLabel = connectionCities.length > 0 ? ` &middot; ${connectionCities.length} connection${connectionCities.length > 1 ? "s" : ""} &middot; ${connectionCities.join(", ")}` : ` &middot; Nonstop`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.navy}" style="background:${C.navy}; border-radius:6px 6px 0 0;">
    <tr>
      <td class="ct-stack" valign="middle" style="padding:13px 22px; font-family:${C.font}; font-size:13px; line-height:18px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#ffffff;">${label}</td>
      ${journey ? `<td class="ct-stack ct-stack-left" valign="middle" align="right" style="padding:13px 22px 13px 0; font-family:${C.font}; font-size:12.5px; line-height:18px; color:${C.onNavyBar};"><strong style="font-weight:600; color:#ffffff;">${formatMinutes(journey.totalJourneyMinutes)}</strong> total journey time${connectionLabel}</td>` : ""}
    </tr>
  </table>`;
}

/**
 * The whole itinerary, leg by leg. `groups` is the caller's own leg grouping (templates.ts groupSegmentsByLeg: the one source of what counts as a leg). Every leg is a navy bar over a white card;
 * a multi-leg trip labels its bars "Flight N · AAA → BBB" (a single leg shows just its route); a layover between two segments of one leg is a Connection strip between their cards.
 */
export function renderItineraryBlocks(
  groups: EmailSegment[][],
  opts: { cancelledSegmentIds?: Set<string>; cancellationState?: JourneyBannerState; boldCabin?: boolean } = {}
): string {
  const { cancelledSegmentIds, cancellationState = "cancelled", boldCabin = false } = opts;
  const isMultiLeg = groups.length > 1;
  return groups
    .map((group, gi) => {
      const first = group[0];
      const last = group[group.length - 1];
      const route = `${escapeHtml(first.departureAirportCode)} → ${escapeHtml(last.arrivalAirportCode)}`;
      const label = isMultiLeg ? `Flight ${gi + 1} · ${route}` : route;
      const journey = calculateJourneyDuration(
        group.map((seg) => ({ departureAt: seg.departureAt, arrivalAt: seg.arrivalAt, departureTimezone: seg.departureTimezone, arrivalTimezone: seg.arrivalTimezone, durationMinutes: seg.durationMinutes }))
      );
      const cards = group
        .map((seg, i) => {
          const prev = i > 0 ? group[i - 1] : null;
          const connectionMinutes = i > 0 ? (journey?.legs[i - 1].connectionMinutesAfter ?? null) : null;
          const isCancelled = !!(seg.id && cancelledSegmentIds?.has(seg.id));
          return (prev && connectionMinutes != null && connectionMinutes >= 0 ? connectionStrip(prev.arrivalCity, connectionMinutes) : i > 0 ? `<div style="height:16px; line-height:16px; font-size:0;">&nbsp;</div>` : "") + segmentBlock(seg, isCancelled ? cancellationState : false, boldCabin);
        })
        .join("");
      return `<div style="margin:${gi === 0 ? "0" : "22px"} 0 0;">${legBar(group, label)}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.panel}" style="background:${C.panel}; border:1px solid ${C.line}; border-top:0; border-radius:0 0 6px 6px;"><tr><td class="ct-leg-pad" style="padding:20px 22px;">${cards}</td></tr></table></div>`;
    })
    .join("");
}

/** The price breakdown: the same rows, in the same order, with the same conditions as before (children / infants / taxes / service fee / gratuity only when present). */
export function renderCorporatePricing(p: EmailPricing): string {
  const symbol = CURRENCY_SYMBOLS[p.currency ?? "USD"];
  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:9px 0; border-bottom:1px solid ${C.line}; font-family:${C.font}; font-size:14.5px; line-height:20px; color:${C.body};">${label}</td>
      <td align="right" style="padding:9px 0; border-bottom:1px solid ${C.line}; font-family:${C.font}; font-size:14.5px; line-height:20px; color:${C.navy}; white-space:nowrap;">${symbol}${value}</td>
    </tr>`;
  const rows: string[] = [];
  rows.push(row(`Adult${p.adults !== 1 ? "s" : ""} × ${p.adults}`, money(p.adults * p.adultPrice)));
  if (p.children > 0) rows.push(row(`Child${p.children !== 1 ? "ren" : ""} × ${p.children}`, money(p.children * p.childPrice)));
  if (p.infants > 0) rows.push(row(`Infant${p.infants !== 1 ? "s" : ""} × ${p.infants}`, money(p.infants * p.infantPrice)));
  if (p.taxes > 0) rows.push(row("Taxes", money(p.taxes)));
  if (p.serviceFee > 0) rows.push(row("Service fee", money(p.serviceFee)));
  if (p.gratuity > 0) rows.push(row("Gratuity", money(p.gratuity)));
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 0;">
    ${rows.join("")}
    <tr>
      <td style="padding:14px 0 0; font-family:${C.font}; font-size:15px; line-height:22px; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; color:${C.navy};">Total</td>
      <td align="right" style="padding:14px 0 0; font-family:${C.font}; font-size:21px; line-height:28px; font-weight:700; color:${C.navy}; white-space:nowrap;">${symbol}${money(p.total)}</td>
    </tr>
  </table>`;
}

/** The Pricing box. */
export function cPricingBox(p: EmailPricing): string {
  return cBox(`${cKicker("Pricing")}${renderCorporatePricing(p)}`, { pad: "18px 22px 20px" });
}

// ───────────────────────────── the page ─────────────────────────────

function headerLogo(company: ResolvedCompanyBranding): string {
  const { width, height } = CORPORATE_LOGO.header;
  if (company.logoEmailOnDarkUrl) {
    return `<img src="${escapeAttr(company.logoEmailOnDarkUrl)}" alt="${escapeAttr(company.name)}" width="${width}" height="${height}" style="display:block; width:${width}px; height:${height}px; object-fit:contain; object-position:left; border:0;" />`;
  }
  if (company.logoEmailUrl) {
    // A logo that cannot be made light (a solid backdrop, mostly pale or colourful artwork) stays exactly as it is, on a white plate.
    return `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#ffffff" style="background:#ffffff; border-radius:6px; padding:8px 12px;"><img src="${escapeAttr(company.logoEmailUrl)}" alt="${escapeAttr(company.name)}" width="${Math.round(width * 0.8)}" height="${Math.round(height * 0.8)}" style="display:block; width:${Math.round(width * 0.8)}px; height:${Math.round(height * 0.8)}px; object-fit:contain; border:0;" /></td></tr></table>`;
  }
  return `<span style="font-family:${C.font}; font-size:21px; font-weight:700; color:#ffffff; letter-spacing:-0.01em;">${escapeHtml(company.name)}</span>`;
}

/** The signature as its own white section: logo, the resolved signature text, the agent's address, then the company and its contact line. */
export function renderCorporateSignature(params: { company: ResolvedCompanyBranding; signatureLinesHtml: string; agentEmail?: string }): string {
  const { company, signatureLinesHtml, agentEmail } = params;
  const { width, height } = CORPORATE_LOGO.signature;
  const contact = [
    company.website ? `<a href="${escapeAttr(company.website)}" style="color:${C.accent}; text-decoration:none; ${WRAP}">${escapeHtml(company.website.replace(/^https?:\/\//, ""))}</a>` : null,
    company.phone ? escapeHtml(company.phone) : null,
  ]
    .filter(Boolean)
    .join(" &middot; ");
  return `${company.logoEmailUrl ? `<img src="${escapeAttr(company.logoEmailUrl)}" alt="${escapeAttr(company.name)}" width="${width}" height="${height}" style="display:block; width:${width}px; height:${height}px; object-fit:contain; object-position:left; border:0; margin:0 0 10px;" />` : ""}
    <p style="margin:0; font-size:14px; line-height:22px; color:${C.navy};">${signatureLinesHtml}</p>
    ${agentEmail ? `<p style="margin:6px 0 0; font-size:13px; line-height:21px;"><a href="mailto:${escapeAttr(agentEmail)}" style="color:${C.muted}; text-decoration:none; ${WRAP}">${escapeHtml(agentEmail)}</a></p>` : ""}
    <p style="margin:10px 0 0; font-size:13px; line-height:20px; font-weight:700; color:${C.navy};">${escapeHtml(company.name)}</p>
    ${contact ? `<p style="margin:0; font-size:13px; line-height:20px; color:${C.muted};">${contact}</p>` : ""}`;
}

/**
 * The phone rules for ONE FLIGHT LEG (the itinerary blocks). They live in their own constant because every page that carries an itinerary needs them: the customer page below and the
 * staff-notification page (templates.ts, renderEmailCard). Without them the three columns of a leg stay side by side at 34% / 32% / 34% of a 375 px screen and the departure cell wraps
 * more than the arrival cell.
 *
 * On a phone, departure, duration strip and arrival stack as full-width blocks (plain table cells made blocks: it works wherever media queries do, with no flexbox, float or positioning,
 * which this project's e-mail rules forbid). Departure and arrival get exactly the same rules, the date and the time share a line, and so do the duration label and value.
 */
export const ITINERARY_PHONE_RULES = `
    .ct-leg-pad { padding:14px 12px !important; }
    .ct-seg-row .ct-seg-cell, .ct-seg-row .ct-seg-cell-mid { display:block !important; width:100% !important; box-sizing:border-box; text-align:left !important; padding:5px 0 !important; }
    .ct-seg-row .ct-seg-cell-right { text-align:left !important; }
    .ct-seg-row .ct-seg-cell-right div { text-align:left !important; }
    .ct-seg-row .ct-seg-cell-mid { padding:6px 0 4px !important; }
    .ct-date, .ct-time { display:inline-block !important; vertical-align:baseline; }
    .ct-date { margin:4px 10px 0 0 !important; }
    .ct-dur-label, .ct-dur-value { display:inline-block !important; vertical-align:baseline; margin-right:8px; }
    .ct-code { font-size:22px !important; line-height:26px !important; }
    .ct-time { font-size:16px !important; line-height:22px !important; }`;

/** The same rules as a stand-alone style element, for a page that has its own stylesheet (the staff-notification page). */
export const ITINERARY_RESPONSIVE_STYLE = `<style>
  @media only screen and (max-width: 480px) {${ITINERARY_PHONE_RULES}
  }
</style>`;

const RESPONSIVE = `<style>
  img { max-width: 100%; height: auto; }
  @media only screen and (max-width: 480px) {
    .ct-outer { padding:12px 6px 20px !important; }
    .ct-px { padding-left: 18px !important; padding-right: 18px !important; }
    .ct-stack { display:block !important; width:100% !important; box-sizing:border-box; }
    .ct-stack-left { text-align:left !important; padding-left:22px !important; padding-top:0 !important; padding-bottom:10px !important; }${ITINERARY_PHONE_RULES}
    .ct-greeting, .ct-hero-title { font-size:20px !important; line-height:26px !important; }
  }
</style>`;

/**
 * The page: navy header (logo in white, a small label on the right), the caller's content on the light band, the separate white signature section, and the navy footer
 * (company name, website, phone — the same facts the plain footer carries). `headerLabel` is the short text on the right of the header ("Flight quote", "Booking confirmation", …).
 *
 * The same page carries the ordinary messages: `prose` wraps the author's words in the message typography (font, size, link and list rules); `signatureHtml` is left out for a marketing
 * e-mail (it has no sending agent); `footerNoticeHtml` is the unsubscribe notice a sequence or marketing e-mail must carry, set under the company line in the footer; `extraHead` adds the
 * author-content and button styles those messages need.
 */
/**
 * "For more information about how we handle your personal information, please see our Privacy Policy." under the company line of every customer-facing e-mail (quote, exchange,
 * cancellation, booking and airline confirmation, manual, inquiry reply, sequence and marketing e-mails all use this page). Staff notifications use a different page and do not carry it.
 * Left out for a company without a policy of its own, and when the message itself already links the same address (never twice).
 */
function privacySentence(company: ResolvedCompanyBranding, alreadyInMessage: string): string {
  const url = companyPrivacyPolicyUrl(company);
  if (!url || alreadyInMessage.includes(url)) return "";
  return `<p style="margin:8px 0 0; font-size:11.5px; line-height:17px; color:${C.onNavyMuted};">For more information about how we handle your personal information, please see our ${cFooterLink(url, "Privacy Policy")}.</p>`;
}

/** What a marketing e-mail is for the person reading it, which decides the first sentence of its footer. */
export type MarketingFooter = { audience: "enquiry" | "subscriber"; unsubscribeUrl: string };

/** The fixed fares disclaimer every marketing e-mail ends with. */
export const FARES_DISCLAIMER = "Fares vary by route, travel dates, and availability.";

/**
 * The footer of a MARKETING e-mail (an automated sequence step or a newsletter campaign): the company only - no person's signature, name or direct line - its address,
 * website and phone, links to its Privacy Policy and Terms of Use where it has them, why the person is receiving it with a working unsubscribe link, and the fares disclaimer.
 * Written in the same table-and-inline-style vocabulary as the rest of the page (no flex, float or positioning).
 */
function marketingFooterHtml(company: ResolvedCompanyBranding, contact: string, footer: MarketingFooter): string {
  const address = companyAddress(company);
  const privacy = companyPrivacyPolicyUrl(company);
  const terms = companyTermsUrl(company);
  const legal = [privacy ? cFooterLink(privacy, "Privacy Policy") : null, terms ? cFooterLink(terms, "Terms of Use") : null].filter(Boolean).join(`<span style="color:${C.onNavyMuted};"> &middot; </span>`);
  const reason =
    footer.audience === "enquiry"
      ? `You are receiving this message following your travel enquiry with ${escapeHtml(company.name)}.`
      : `You are receiving this message because you subscribed to updates from ${escapeHtml(company.name)}.`;
  return [
    `<p style="margin:0; font-size:12px; line-height:18px; font-weight:700; color:#ffffff;">${escapeHtml(company.name)}</p>`,
    address ? `<p style="margin:0; font-size:12px; line-height:18px; color:${C.onNavyMuted};">${escapeHtml(address)}</p>` : "",
    contact ? `<p style="margin:0; font-size:12px; line-height:18px;">${contact}</p>` : "",
    legal ? `<p style="margin:8px 0 0; font-size:12px; line-height:18px;">${legal}</p>` : "",
    cFooterNotice(`${reason} Don't want these updates? ${cFooterLink(footer.unsubscribeUrl, "Unsubscribe")}.`),
    `<p style="margin:8px 0 0; font-size:11.5px; line-height:17px; color:${C.onNavyMuted};">${FARES_DISCLAIMER}</p>`,
  ]
    .filter(Boolean)
    .join("\n            ");
}

export function renderCorporateEmail(params: {
  company: ResolvedCompanyBranding;
  bodyHtml: string;
  signatureHtml?: string;
  preheader?: string;
  headerLabel?: { line1: string; line2?: string };
  maxWidth?: number;
  prose?: { fontSize: number; lineHeight: string };
  footerNoticeHtml?: string;
  /** A marketing e-mail: replaces the whole footer with the company-only marketing footer (see marketingFooterHtml). Such an e-mail never carries a signature. */
  marketingFooter?: MarketingFooter;
  extraHead?: string;
}): string {
  const { company, bodyHtml, signatureHtml, preheader, headerLabel, maxWidth = 640, prose, footerNoticeHtml, extraHead, marketingFooter } = params;
  const content = prose
    ? `<div class="ct-prose" style="font-family:${C.font}; font-size:${prose.fontSize}px; line-height:${prose.lineHeight}; color:${C.body}; word-wrap:break-word; overflow-wrap:anywhere;">${bodyHtml}</div>`
    : bodyHtml;
  const contact = [
    company.website ? `<a href="${escapeAttr(company.website)}" style="color:${C.onNavyMuted}; text-decoration:none; ${WRAP}">${escapeHtml(company.website.replace(/^https?:\/\//, ""))}</a>` : null,
    company.phone ? `<span style="color:${C.onNavyMuted};">${escapeHtml(company.phone)}</span>` : null,
  ]
    .filter(Boolean)
    .join(`<span style="color:${C.onNavyMuted};"> &middot; </span>`);
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="X-UA-Compatible" content="IE=edge" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<![endif]-->
${RESPONSIVE}
${extraHead ?? ""}
</head>
<body style="margin:0; padding:0; background:${C.page};" bgcolor="${C.page}">
${preheader ? renderPreheader(preheader).replace(EMAIL_TOKENS.pageBackground, C.page) : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.page}" style="background:${C.page};">
  <tr>
    <td class="ct-outer" align="center" style="padding:20px 12px 28px; font-family:${C.font};">
      <!--[if mso]><table role="presentation" width="${maxWidth}" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${maxWidth}px; margin:0 auto; table-layout:fixed;">
        <tr>
          <td class="ct-px" bgcolor="${C.navy}" style="background:${C.navy}; padding:20px 32px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
              <td valign="middle">${headerLogo(company)}</td>
              ${headerLabel ? `<td valign="middle" align="right" style="padding-left:12px; font-family:${C.font}; font-size:11px; line-height:16px; font-weight:600; letter-spacing:0.18em; text-transform:uppercase; color:${C.onNavyMuted};">${escapeHtml(headerLabel.line1)}${headerLabel.line2 ? `<br /><span style="font-weight:500; letter-spacing:0.08em; color:${C.onNavyLight};">${escapeHtml(headerLabel.line2)}</span>` : ""}</td>` : ""}
            </tr></table>
          </td>
        </tr>
        <tr><td class="ct-px" bgcolor="${C.band}" style="background:${C.band}; padding:${prose ? "28px 32px 12px" : "26px 32px 24px"}; text-align:left;">${content}</td></tr>
        ${signatureHtml && !marketingFooter ? `<tr><td class="ct-px" bgcolor="${C.panel}" style="background:${C.panel}; padding:22px 32px; border-top:1px solid ${C.line}; text-align:left; font-family:${C.font};">${signatureHtml}</td></tr>` : ""}
        <tr>
          <td class="ct-px" bgcolor="${C.navy}" style="background:${C.navy}; padding:18px 32px; font-family:${C.font};">
            ${marketingFooter
              ? marketingFooterHtml(company, contact, marketingFooter)
              : `<p style="margin:0; font-size:12px; line-height:18px; font-weight:700; color:#ffffff;">${escapeHtml(company.name)}</p>
            ${contact ? `<p style="margin:0; font-size:12px; line-height:18px;">${contact}</p>` : ""}
            ${privacySentence(company, `${bodyHtml}${signatureHtml ?? ""}${footerNoticeHtml ?? ""}`)}
            ${footerNoticeHtml ?? ""}`}
          </td>
        </tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td>
  </tr>
</table>
</body>
</html>`;
}
